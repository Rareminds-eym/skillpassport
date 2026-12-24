/* eslint-disable @typescript-eslint/no-explicit-any */
import { SubscriptionSettingsSection } from '@/features/subscription';
import { apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';
import { PASSWORD_MIN } from '@/shared/constants';
import type { SchoolInternalRole } from '@/shared/types/permissions';
import { SearchBar } from '@/shared/ui';
import {
  AcademicCapIcon,
  ArrowDownTrayIcon,
  ArrowPathIcon,
  BellIcon,
  BuildingOfficeIcon,
  CalendarDaysIcon,
  CheckIcon,
  ClockIcon,
  Cog6ToothIcon,
  CreditCardIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  EyeSlashIcon,
  LockClosedIcon,
  PencilSquareIcon,
  PlusCircleIcon,
  ShieldCheckIcon,
  TrashIcon,
  UserGroupIcon,
  XMarkIcon
} from "@heroicons/react/24/outline";
import { useEffect, useState, useMemo } from "react";
import toast from 'react-hot-toast';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

const logger = getLogger('school-admin-settings');


/* ==============================
   TYPES & INTERFACES
   ============================== */
// School-internal feature-permission roles (NOT SSO `UserRole`). Consolidated
// in task 6.3 onto the shared `SchoolInternalRole` type from
// `@/shared/types/permissions` (was an interim local copy introduced in task
// 6.2). The canonical SSO `UserRole` lives only in the generated module.

interface User {
  id: string;
  name: string;
  email: string;
  role: SchoolInternalRole;
  status: "active" | "inactive" | "suspended";
  lastLogin: string;
  permissions: string[];
  createdAt: string;
}

interface AcademicYear {
  id: string;
  year: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  totalDays: number;
  daysElapsed: number;
}

interface SystemConfig {
  schoolName: string;
  schoolCode: string;
  address: string;
  phone: string;
  email: string;
  sessionTimeout: number;
  maxLoginAttempts: number;
  passwordExpiryDays: number;
  enableMFA: boolean;
  enableBiometric: boolean;
}

interface NotificationSetting {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
}

interface ClassConfig {
  id: string;
  grade: string;
  academicYear: string;
  baseName: string;
  name: string;
  sections: string[];
  capacity: number;
}

interface SubjectConfig {
  id: string;
  isShared?: boolean;
  name: string;
  code: string;
  type: "core" | "elective" | "skill";
  classes: string[];
}

function classFromRecord(cls: any): ClassConfig {
  return { id: cls.id, name: cls.name || cls.grade,
    baseName: cls.metadata?.base_name || (cls.section && cls.name?.endsWith(` - ${cls.section}`) ? cls.name.slice(0, -(` - ${cls.section}`).length) : cls.name || `Grade ${cls.grade}`),
    grade: cls.grade, academicYear: cls.academic_year, sections: cls.section ? [cls.section] : [], capacity: cls.max_learners,
  };
}
function subjectFromRecord(subject: any): SubjectConfig {
  return { id: subject.id, name: subject.name, code: subject.subject_code || '', type: subject.subject_type || 'core',
    classes: subject.class_ids || [], isShared: subject.school_id === null };
}

/* ==============================
   MODAL WRAPPER
   ============================== */
const ModalWrapper = ({
  title,
  subtitle,
  children,
  isOpen,
  onClose,
  size = "default",
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
  size?: "default" | "large";
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center p-4">
        <div
          className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm transition-opacity"
          onClick={onClose}
        />
        <div
          className={`relative w-full ${size === "large" ? "max-w-4xl" : "max-w-2xl"
            } transform overflow-hidden rounded-2xl bg-white shadow-2xl transition-all`}
        >
          <div className="flex items-start justify-between border-b border-gray-100 px-6 py-5">
            <div className="flex-1">
              <h2 className="text-xl font-semibold text-gray-900">{title}</h2>
              {subtitle && (
                <p className="mt-1 text-sm text-gray-500">{subtitle}</p>
              )}
            </div>
            <button
              onClick={onClose}
              className="ml-4 rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <div className="p-6 max-h-[calc(100vh-200px)] overflow-y-auto">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==============================
   STATS CARD
   ============================== */
const StatsCard = ({
  label,
  value,
  icon: Icon,
  color = "blue",
  onClick,
}: {
  label: string;
  value: number | string;
  icon: any;
  color?: "blue" | "green" | "purple" | "amber" | "red" | "indigo";
  onClick?: () => void;
}) => {
  const colorClasses = {
    blue: "bg-blue-50 text-blue-600 border-blue-200",
    green: "bg-green-50 text-green-600 border-green-200",
    purple: "bg-purple-50 text-purple-600 border-purple-200",
    amber: "bg-amber-50 text-amber-600 border-amber-200",
    red: "bg-red-50 text-red-600 border-red-200",
    indigo: "bg-indigo-50 text-indigo-600 border-indigo-200",
  };

  return (
    <div
      onClick={onClick}
      className={`bg-white rounded-xl border border-gray-200 p-5 shadow-sm hover:shadow-md transition-all ${onClick ? "cursor-pointer" : ""
        }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex-1">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
            {label}
          </p>
          <p className="text-2xl font-bold text-gray-900">{value}</p>
        </div>
        <div
          className={`p-3 rounded-xl border ${colorClasses[color]} transition-colors`}
        >
          <Icon className="h-6 w-6" />
        </div>
      </div>
    </div>
  );
};

/* ==============================
   USER MANAGEMENT MODAL (FULLY FUNCTIONAL)
   ============================== */
const UserManagementModal = ({
  isOpen,
  onClose,
  onSaved,
  editUser,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (user: User) => void;
  editUser?: User | null;
}) => {
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    role: "class_teacher" as SchoolInternalRole,
    status: "active" as "active" | "inactive" | "suspended",
    permissions: [] as string[],
  });
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Load edit user data
  useEffect(() => {
    if (editUser && isOpen) {
      setFormData({
        name: editUser.name,
        email: editUser.email,
        role: editUser.role,
        status: editUser.status,
        permissions: editUser.permissions,
      });
    } else if (!editUser && isOpen) {
      setFormData({
        name: "",
        email: "",
        role: "class_teacher",
        status: "active",
        permissions: [],
      });
      setPassword("");
      setErrors({});
    }
  }, [editUser, isOpen]);

  const roleOptions: { value: SchoolInternalRole; label: string }[] = [
    { value: "principal", label: "Principal" },
    { value: "vice_principal", label: "Vice Principal" },
    { value: "class_teacher", label: "Class Teacher" },
    { value: "subject_teacher", label: "Subject Teacher" },
    { value: "accountant", label: "Accountant" },
    { value: "librarian", label: "Librarian" },
    { value: "it_admin", label: "IT Admin" },
    { value: "career_counselor", label: "Career Counselor" },
  ];

  const availablePermissions = [
    { id: "learner_view", label: "View Learners", module: "Learner Management" },
    { id: "learner_create", label: "Create Learners", module: "Learner Management" },
    { id: "learner_edit", label: "Edit Learners", module: "Learner Management" },
    { id: "learner_delete", label: "Delete Learners", module: "Learner Management" },
    { id: "attendance_mark", label: "Mark Attendance", module: "Attendance" },
    { id: "attendance_edit", label: "Edit Attendance", module: "Attendance" },
    { id: "exam_create", label: "Create Exams", module: "Exams" },
    { id: "exam_marks", label: "Enter Marks", module: "Exams" },
    { id: "exam_publish", label: "Publish Results", module: "Exams" },
    { id: "fee_view", label: "View Fees", module: "Finance" },
    { id: "fee_collect", label: "Collect Fees", module: "Finance" },
    { id: "library_issue", label: "Issue Books", module: "Library" },
    { id: "career_view", label: "View Career Data", module: "Career Module" },
    { id: "career_counsel", label: "Career Counseling", module: "Career Module" },
    { id: "online_sessions_create", label: "Create & Host Online Sessions (Classroom & Webinar)", module: "Online Sessions" },
    { id: "settings_manage", label: "Manage Settings", module: "System" },
  ];

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.name.trim()) {
      newErrors.name = "Name is required";
    }
    if (!formData.email.trim()) {
      newErrors.email = "Email is required";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      newErrors.email = "Invalid email format";
    }
    if (!editUser && !password) {
      newErrors.password = "Password is required";
    }
    if (password && password.length < PASSWORD_MIN) {
      newErrors.password = `Password must be at least ${PASSWORD_MIN} characters`;
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = () => {
    if (!validate()) return;

    setSubmitting(true);
    setTimeout(() => {
      onSaved({
        id: editUser?.id || Date.now().toString(),
        name: formData.name.trim(),
        email: formData.email.trim(),
        role: formData.role,
        status: formData.status,
        permissions: formData.permissions,
        lastLogin: editUser?.lastLogin || "Never",
        createdAt: editUser?.createdAt || new Date().toISOString(),
      });
      setSubmitting(false);
      onClose();
    }, 400);
  };

  const togglePermission = (permId: string) => {
    setFormData((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(permId)
        ? prev.permissions.filter((p) => p !== permId)
        : [...prev.permissions, permId],
    }));
  };

  const selectAllPermissions = () => {
    setFormData((prev) => ({
      ...prev,
      permissions: availablePermissions.map((p) => p.id),
    }));
  };

  const clearAllPermissions = () => {
    setFormData((prev) => ({
      ...prev,
      permissions: [],
    }));
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title={editUser ? "Edit User" : "Add New User"}
      subtitle={editUser ? "Update user details and permissions" : "Create a new user account"}
      size="large"
    >
      {Object.keys(errors).length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800 mb-1">
              Please fix the following errors:
            </p>
            <ul className="list-disc list-inside text-sm text-red-700 space-y-0.5">
              {Object.values(errors).map((error, idx) => (
                <li key={idx}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Full Name <span className="text-red-500">*</span>
          </label>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className={`w-full rounded-lg border ${errors.name ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="John Doe"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Email <span className="text-red-500">*</span>
          </label>
          <input
            type="email"
            value={formData.email}
            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
            className={`w-full rounded-lg border ${errors.email ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="john@school.com"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Role <span className="text-red-500">*</span>
          </label>
          <select
            value={formData.role}
            onChange={(e) =>
              setFormData({ ...formData, role: e.target.value as SchoolInternalRole })
            }
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          >
            {roleOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Status <span className="text-red-500">*</span>
          </label>
          <select
            value={formData.status}
            onChange={(e) =>
              setFormData({
                ...formData,
                status: e.target.value as "active" | "inactive" | "suspended",
              })
            }
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>

        {!editUser && (
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Password <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`w-full rounded-lg border ${errors.password ? "border-red-300" : "border-gray-300"
                  } px-4 py-2.5 pr-10 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
                placeholder="Min 8 characters"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showPassword ? (
                  <EyeSlashIcon className="h-5 w-5" />
                ) : (
                  <EyeIcon className="h-5 w-5" />
                )}
              </button>
            </div>
          </div>
        )}

        <div className="md:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <label className="block text-sm font-medium text-gray-700">
              Permissions ({formData.permissions.length} selected)
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={selectAllPermissions}
                className="text-xs text-indigo-600 hover:text-indigo-700 font-medium"
              >
                Select All
              </button>
              <span className="text-gray-300">|</span>
              <button
                type="button"
                onClick={clearAllPermissions}
                className="text-xs text-gray-600 hover:text-gray-700 font-medium"
              >
                Clear All
              </button>
            </div>
          </div>
          <div className="border border-gray-200 rounded-lg p-4 max-h-64 overflow-y-auto">
            {Object.entries(
              availablePermissions.reduce((acc, perm) => {
                if (!acc[perm.module]) acc[perm.module] = [];
                acc[perm.module].push(perm);
                return acc;
              }, {} as Record<string, typeof availablePermissions>)
            ).map(([module, perms]) => (
              <div key={module} className="mb-4 last:mb-0">
                <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">
                  {module}
                </h4>
                <div className="space-y-2">
                  {perms.map((perm) => (
                    <label
                      key={perm.id}
                      className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 p-2 rounded-lg transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={formData.permissions.includes(perm.id)}
                        onChange={() => togglePermission(perm.id)}
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="text-sm text-gray-700">{perm.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editUser ? "Updating..." : "Creating..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editUser ? "Update User" : "Create User"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   SYSTEM CONFIG MODAL (FULLY FUNCTIONAL)
   ============================== */
const SystemConfigModal = ({
  isOpen,
  onClose,
  config,
  onSaved,
  schoolId,
}: {
  isOpen: boolean;
  onClose: () => void;
  config: SystemConfig;
  onSaved: (config: SystemConfig) => void;
  schoolId: string | null;
}) => {
  const [formData, setFormData] = useState<SystemConfig>(config);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setFormData(config);
    }
  }, [config, isOpen]);

  const handleSubmit = async () => {
    if (!schoolId) {
      toast.error("School ID not found");
      return;
    }

    setSubmitting(true);
    try {
      await apiPost('/school-admin/settings', {
        action: 'updateOrganization',
        id: schoolId,
        name: formData.schoolName,
        address: formData.address,
        phone: formData.phone,
        email: formData.email,
      });

      onSaved(formData);
      onClose();
      toast.success("School information updated successfully");
    } catch (error) {
      logger.error('Error in handleSubmit', error);
      toast.error("Failed to update school information");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title="System Configuration"
      subtitle="Configure system-wide settings and security policies"
      size="large"
    >
      <div className="space-y-6">
        <div className="border-b border-gray-200 pb-4">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">School Information</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                School Name
              </label>
              <input
                value={formData.schoolName}
                onChange={(e) =>
                  setFormData({ ...formData, schoolName: e.target.value })
                }
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                School Code
              </label>
              <input
                value={formData.schoolCode}
                onChange={(e) =>
                  setFormData({ ...formData, schoolCode: e.target.value })
                }
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Address
              </label>
              <textarea
                value={formData.address}
                onChange={(e) =>
                  setFormData({ ...formData, address: e.target.value })
                }
                rows={2}
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Phone
              </label>
              <input
                value={formData.phone}
                onChange={(e) =>
                  setFormData({ ...formData, phone: e.target.value })
                }
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Email
              </label>
              <input
                type="email"
                value={formData.email}
                onChange={(e) =>
                  setFormData({ ...formData, email: e.target.value })
                }
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>
        </div>

        <div className="border-b border-gray-200 pb-4">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">Security Settings</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Session Timeout (minutes)
              </label>
              <input
                type="number"
                value={formData.sessionTimeout}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    sessionTimeout: parseInt(e.target.value) || 30,
                  })
                }
                min="5"
                max="120"
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Max Login Attempts
              </label>
              <input
                type="number"
                value={formData.maxLoginAttempts}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    maxLoginAttempts: parseInt(e.target.value) || 3,
                  })
                }
                min="3"
                max="10"
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Password Expiry (days)
              </label>
              <input
                type="number"
                value={formData.passwordExpiryDays}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    passwordExpiryDays: parseInt(e.target.value) || 90,
                  })
                }
                min="30"
                max="365"
                className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-gray-900 mb-4">Advanced Features</h3>
          <div className="space-y-3">
            <label className="flex items-center justify-between p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors">
              <div className="flex items-center gap-3">
                <ShieldCheckIcon className="h-5 w-5 text-indigo-600" />
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    Multi-Factor Authentication
                  </p>
                  <p className="text-xs text-gray-500">
                    Require MFA for admin users
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={formData.enableMFA}
                onChange={(e) =>
                  setFormData({ ...formData, enableMFA: e.target.checked })
                }
                className="h-5 w-5 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
              />
            </label>

            <label className="flex items-center justify-between p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors">
              <div className="flex items-center gap-3">
                <LockClosedIcon className="h-5 w-5 text-green-600" />
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    Biometric Attendance
                  </p>
                  <p className="text-xs text-gray-500">
                    Enable RFID/fingerprint integration
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={formData.enableBiometric}
                onChange={(e) =>
                  setFormData({ ...formData, enableBiometric: e.target.checked })
                }
                className="h-5 w-5 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
              />
            </label>
          </div>
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              Saving...
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              Save Configuration
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   ACADEMIC YEAR MODAL (NEW - FULLY FUNCTIONAL)
   ============================== */
const AcademicYearModal = ({
  isOpen,
  onClose,
  onSaved,
  editYear,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (year: AcademicYear) => Promise<void>;
  editYear?: AcademicYear | null;
}) => {
  const [formData, setFormData] = useState({
    year: "",
    startDate: "",
    endDate: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editYear && isOpen) {
      setFormData({
        year: editYear.year,
        startDate: editYear.startDate,
        endDate: editYear.endDate,
      });
    } else if (!editYear && isOpen) {
      setFormData({
        year: "",
        startDate: "",
        endDate: "",
      });
      setErrors({});
    }
  }, [editYear, isOpen]);

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.year.trim()) {
      newErrors.year = "Academic year is required";
    } else if (!/^[1-9][0-9]{3}-[1-9][0-9]{3}$/.test(formData.year.trim())) {
      newErrors.year = "Use two four-digit years in YYYY-YYYY format, for example 2026-2027.";
    } else if (Number(formData.year.trim().slice(5)) !== Number(formData.year.trim().slice(0, 4)) + 1) {
      newErrors.year = "Academic years must be consecutive, for example 2026-2027.";
    }
    if (!formData.startDate) {
      newErrors.startDate = "Start date is required";
    }
    if (!formData.endDate) {
      newErrors.endDate = "End date is required";
    }
    if (formData.startDate && formData.endDate && formData.startDate >= formData.endDate) {
      newErrors.endDate = "End date must be after start date";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (submitting || !validate()) return;

    setSubmitting(true);
    try {
      const start = new Date(formData.startDate);
      const end = new Date(formData.endDate);
      const totalDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      const today = new Date();
      const daysElapsed = today > start ? Math.ceil((today.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) : 0;

      await onSaved({
        id: editYear?.id || Date.now().toString(),
        year: formData.year.trim(),
        startDate: formData.startDate,
        endDate: formData.endDate,
        isActive: editYear?.isActive || false,
        totalDays,
        daysElapsed: Math.min(daysElapsed, totalDays),
      });
      // Successful saves are closed by the parent after navigation is decided.
    } catch (error) {
      setErrors({ submit: error instanceof Error ? error.message : 'Could not save academic year.' });
    } finally { setSubmitting(false); }
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={() => { if (!submitting) onClose(); }}
      title={editYear ? "Edit Academic Year" : "Add Academic Year"}
      subtitle={editYear ? "Update academic year details" : "Create a new academic year"}
    >
      {Object.keys(errors).length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800 mb-1">
              Please fix the following errors:
            </p>
            <ul className="list-disc list-inside text-sm text-red-700 space-y-0.5">
              {Object.values(errors).map((error, idx) => (
                <li key={idx}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label htmlFor="academic-year-label" className="block text-sm font-medium text-gray-700 mb-2">
            Academic Year <span className="text-red-500">*</span>
          </label>
          <input
            id="academic-year-label"
            value={formData.year}
            onChange={(e) => setFormData({ ...formData, year: e.target.value })}
            maxLength={9}
            pattern="[1-9][0-9]{3}-[1-9][0-9]{3}"
            aria-invalid={Boolean(errors.year)}
            aria-describedby="academic-year-format"
            className={`w-full rounded-lg border ${errors.year ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="e.g., 2026-2027"
          />
          <p id="academic-year-format" className={`mt-1.5 text-xs ${errors.year ? 'text-red-600' : 'text-gray-500'}`}>
            {errors.year || 'Use consecutive four-digit years: YYYY-YYYY.'}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Start Date <span className="text-red-500">*</span>
          </label>
          <input
            type="date"
            value={formData.startDate}
            onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
            className={`w-full rounded-lg border ${errors.startDate ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            End Date <span className="text-red-500">*</span>
          </label>
          <input
            type="date"
            value={formData.endDate}
            onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
            className={`w-full rounded-lg border ${errors.endDate ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
          />
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={() => { if (!submitting) onClose(); }}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editYear ? "Updating..." : "Creating..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editYear ? "Update Year" : "Create Year"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   ROLE PERMISSIONS MODAL (NEW - FULLY FUNCTIONAL)
   ============================== */
const RolePermissionsModal = ({
  isOpen,
  onClose,
  role,
  currentPermissions,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  role: string;
  currentPermissions: string[];
  onSaved: (permissions: string[]) => void;
}) => {
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedPermissions(currentPermissions);
    }
  }, [isOpen, currentPermissions]);

  const availablePermissions = [
    { id: "learner_view", label: "View Learners", module: "Learner Management" },
    { id: "learner_create", label: "Create Learners", module: "Learner Management" },
    { id: "learner_edit", label: "Edit Learners", module: "Learner Management" },
    { id: "learner_delete", label: "Delete Learners", module: "Learner Management" },
    { id: "attendance_mark", label: "Mark Attendance", module: "Attendance" },
    { id: "attendance_edit", label: "Edit Attendance", module: "Attendance" },
    { id: "exam_create", label: "Create Exams", module: "Exams" },
    { id: "exam_marks", label: "Enter Marks", module: "Exams" },
    { id: "exam_publish", label: "Publish Results", module: "Exams" },
    { id: "fee_view", label: "View Fees", module: "Finance" },
    { id: "fee_collect", label: "Collect Fees", module: "Finance" },
    { id: "library_issue", label: "Issue Books", module: "Library" },
    { id: "career_view", label: "View Career Data", module: "Career Module" },
    { id: "career_counsel", label: "Career Counseling", module: "Career Module" },
    { id: "online_sessions_create", label: "Create & Host Online Sessions (Classroom & Webinar)", module: "Online Sessions" },
    { id: "settings_manage", label: "Manage Settings", module: "System" },
  ];

  const togglePermission = (permId: string) => {
    setSelectedPermissions((prev) =>
      prev.includes(permId)
        ? prev.filter((p) => p !== permId)
        : [...prev, permId]
    );
  };

  const selectAllPermissions = () => {
    setSelectedPermissions(availablePermissions.map((p) => p.id));
  };

  const clearAllPermissions = () => {
    setSelectedPermissions([]);
  };

  const handleSubmit = () => {
    setSubmitting(true);
    setTimeout(() => {
      onSaved(selectedPermissions);
      setSubmitting(false);
      onClose();
    }, 400);
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title={`Configure ${role} Permissions`}
      subtitle="Select permissions for this role"
      size="large"
    >
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-gray-600">
          {selectedPermissions.length} of {availablePermissions.length} permissions selected
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={selectAllPermissions}
            className="text-xs text-indigo-600 hover:text-indigo-700 font-medium"
          >
            Select All
          </button>
          <span className="text-gray-300">|</span>
          <button
            type="button"
            onClick={clearAllPermissions}
            className="text-xs text-gray-600 hover:text-gray-700 font-medium"
          >
            Clear All
          </button>
        </div>
      </div>

      <div className="border border-gray-200 rounded-lg p-4 max-h-96 overflow-y-auto">
        {Object.entries(
          availablePermissions.reduce((acc, perm) => {
            if (!acc[perm.module]) acc[perm.module] = [];
            acc[perm.module].push(perm);
            return acc;
          }, {} as Record<string, typeof availablePermissions>)
        ).map(([module, perms]) => (
          <div key={module} className="mb-4 last:mb-0">
            <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">
              {module}
            </h4>
            <div className="space-y-2">
              {perms.map((perm) => (
                <label
                  key={perm.id}
                  className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 p-2 rounded-lg transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={selectedPermissions.includes(perm.id)}
                    onChange={() => togglePermission(perm.id)}
                    className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span className="text-sm text-gray-700">{perm.label}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-6 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              Saving...
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              Save Permissions
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   CLASS CONFIGURATION MODAL (NEW - FULLY FUNCTIONAL)
   ============================== */
const ClassConfigModal = ({
  isOpen,
  onClose,
  onSaved,
  editClass,
  academicYears,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (classConfig: ClassConfig) => Promise<void>;
  academicYears: string[];
  editClass?: ClassConfig | null;
}) => {
  const [formData, setFormData] = useState({
    name: "",
    grade: "",
    academicYear: "",
    sections: [] as string[],
    capacity: 40,
  });
  const [sectionInput, setSectionInput] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editClass && isOpen) {
      setFormData({
        name: editClass.baseName,
        grade: editClass.grade,
        academicYear: editClass.academicYear,
        sections: editClass.sections,
        capacity: editClass.capacity,
      });
    } else if (!editClass && isOpen) {
      setFormData({
        name: "",
        grade: "",
        academicYear: academicYears[0] || "",
        sections: [],
        capacity: 40,
      });
      setErrors({});
    }
  }, [editClass, isOpen]);

  useEffect(() => {
    if (isOpen && !formData.academicYear && academicYears[0]) setFormData(previous => ({ ...previous, academicYear: academicYears[0] }));
  }, [academicYears, isOpen, formData.academicYear]);

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (formData.name.trim().length < 2) {
      newErrors.name = "Class name must have at least 2 characters";
    }
    if (formData.sections.length === 0) {
      newErrors.sections = "At least one section is required";
    }
    if (!formData.grade.trim().replace(/^(grade|class)\s+/i, "")) newErrors.grade = 'Grade is required, for example 10.';
    if (!formData.academicYear) newErrors.academicYear = 'Select an academic year.';
    if (editClass && formData.sections.length !== 1) newErrors.sections = 'Edit one section at a time.';
    if (!Number.isInteger(formData.capacity) || formData.capacity < 1 || formData.capacity > 100) {
      newErrors.capacity = "Capacity must be a whole number between 1 and 100";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;

    setSubmitting(true);
    try {
      await onSaved({
        id: editClass?.id || Date.now().toString(),
        name: formData.name.trim(),
        baseName: formData.name.trim(),
        grade: formData.grade.trim(),
        academicYear: formData.academicYear,
        sections: formData.sections,
        capacity: formData.capacity,
      });
      onClose();
    } catch (error) {
      setErrors({ submit: error instanceof Error ? error.message : 'Could not save class.' });
    } finally { setSubmitting(false); }
  };

  const addSection = () => {
    if (editClass && formData.sections.length >= 1) { setErrors({ sections: 'Remove the current section before entering its replacement.' }); return; }
    if (sectionInput.trim() && !formData.sections.includes(sectionInput.trim().toUpperCase())) {
      setFormData({
        ...formData,
        sections: [...formData.sections, sectionInput.trim().toUpperCase()],
      });
      setSectionInput("");
    }
  };

  const removeSection = (section: string) => {
    setFormData({
      ...formData,
      sections: formData.sections.filter((s) => s !== section),
    });
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={() => { if (!submitting) onClose(); }}
      title={editClass ? "Edit Class" : "Add Class"}
      subtitle={editClass ? "Update class configuration" : "Create a new class"}
    >
      {Object.keys(errors).length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800 mb-1">
              Please fix the following errors:
            </p>
            <ul className="list-disc list-inside text-sm text-red-700 space-y-0.5">
              {Object.values(errors).map((error, idx) => (
                <li key={idx}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-gray-700">Grade <span className="text-red-500">*</span>
            <input value={formData.grade} maxLength={20} onChange={e => setFormData({ ...formData, grade: e.target.value.replace(/^(grade|class)\s+/i, "") })} placeholder="e.g. 10" className="mt-2 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm" />
          </label>
          <label className="block text-sm font-medium text-gray-700">Academic year <span className="text-red-500">*</span>
            <select value={formData.academicYear} onChange={e => setFormData({ ...formData, academicYear: e.target.value })} className="mt-2 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm"><option value="">Select academic year</option>{academicYears.map(year => <option key={year} value={year}>{year}</option>)}</select>
          </label>
        </div>
        {!academicYears.length && <p className="text-sm text-amber-700">Add an active academic year in Settings before creating a class.</p>}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Class name (without section) <span className="text-red-500">*</span>
          </label>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className={`w-full rounded-lg border ${errors.name ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="e.g., Class 10, Grade 9"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Sections <span className="text-red-500">*</span>
          </label>
          <div className="flex gap-2 mb-3">
            <input
              value={sectionInput}
              onChange={(e) => setSectionInput(e.target.value)}
              onKeyPress={(e) => e.key === "Enter" && addSection()}
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
              placeholder="Enter section (e.g., A, B, C)"
              maxLength={5}
            />
            <button
              type="button"
              onClick={addSection}
              className="px-4 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium"
            >
              Add
            </button>
          </div>
          {formData.sections.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {formData.sections.map((section) => (
                <span
                  key={section}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 text-indigo-700 rounded-lg text-sm font-medium"
                >
                  Section {section}
                  <button
                    type="button"
                    onClick={() => removeSection(section)}
                    className="hover:text-indigo-900"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {errors.sections && (
            <p className="mt-2 text-sm text-red-600">{errors.sections}</p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Capacity per Section <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            value={formData.capacity}
            onChange={(e) =>
              setFormData({ ...formData, capacity: parseInt(e.target.value) || 0 })
            }
            min="1"
            max="100"
            className={`w-full rounded-lg border ${errors.capacity ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
          />
        </div>
      </div>

      <div className="mt-6 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editClass ? "Updating..." : "Creating..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editClass ? "Update Class" : "Create Class"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   SUBJECT CONFIGURATION MODAL (NEW - FULLY FUNCTIONAL)
   ============================== */
const SubjectConfigModal = ({
  isOpen,
  onClose,
  onSaved,
  editSubject,
  availableClasses,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (subject: SubjectConfig) => void | Promise<void>;
  editSubject?: SubjectConfig | null;
  availableClasses: ClassConfig[];
}) => {
  const [formData, setFormData] = useState({
    name: "",
    code: "",
    type: "core" as "core" | "elective" | "skill",
    classes: [] as string[],
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editSubject && isOpen) {
      setFormData({
        name: editSubject.name,
        code: editSubject.code,
        type: editSubject.type,
        classes: editSubject.classes,
      });
    } else if (!editSubject && isOpen) {
      setFormData({
        name: "",
        code: "",
        type: "core",
        classes: [],
      });
      setErrors({});
    }
  }, [editSubject, isOpen]);

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.name.trim()) {
      newErrors.name = "Subject name is required";
    }
    if (!formData.code.trim()) {
      newErrors.code = "Subject code is required";
    }
    if (formData.classes.length === 0) {
      newErrors.classes = "At least one class must be selected";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;

    setSubmitting(true);
    try {
      await onSaved({
        id: editSubject?.id || Date.now().toString(),
        name: formData.name.trim(),
        code: formData.code.trim().toUpperCase(),
        type: formData.type,
        classes: formData.classes,
      });
      // The parent closes or returns to Curriculum Builder only after a successful save.
    } catch (error) {
      setErrors({ submit: error instanceof Error ? error.message : 'Could not save subject.' });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleClass = (classId: string) => {
    setFormData((prev) => ({
      ...prev,
      classes: prev.classes.includes(classId)
        ? prev.classes.filter((c) => c !== classId)
        : [...prev.classes, classId],
    }));
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={() => { if (!submitting) onClose(); }}
      title={editSubject ? "Edit Subject" : "Add Subject"}
      subtitle={editSubject ? "Update subject configuration" : "Create a new subject"}
    >
      {Object.keys(errors).length > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800 mb-1">
              Please fix the following errors:
            </p>
            <ul className="list-disc list-inside text-sm text-red-700 space-y-0.5">
              {Object.values(errors).map((error, idx) => (
                <li key={idx}>{error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Subject Name <span className="text-red-500">*</span>
          </label>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className={`w-full rounded-lg border ${errors.name ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="e.g., Mathematics, Physics"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Subject Code <span className="text-red-500">*</span>
          </label>
          <input
            value={formData.code}
            onChange={(e) => setFormData({ ...formData, code: e.target.value })}
            className={`w-full rounded-lg border ${errors.code ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20`}
            placeholder="e.g., MATH101, PHY201"
            maxLength={10}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Subject Type <span className="text-red-500">*</span>
          </label>
          <select
            value={formData.type}
            onChange={(e) =>
              setFormData({ ...formData, type: e.target.value as "core" | "elective" | "skill" })
            }
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="core">Core Subject</option>
            <option value="elective">Elective Subject</option>
            <option value="skill">Skill Subject</option>
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Applicable Classes <span className="text-red-500">*</span>
          </label>
          <div className="border border-gray-200 rounded-lg p-3 max-h-48 overflow-y-auto">
            {availableClasses.length === 0 ? (
              <p className="text-sm text-gray-500 text-center py-4">
                No classes available. Please add classes first.
              </p>
            ) : (
              <div className="space-y-2">
                {availableClasses.map((cls) => (
                  <label
                    key={cls.id}
                    className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 p-2 rounded-lg transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={formData.classes.includes(cls.id)}
                      onChange={() => toggleClass(cls.id)}
                      className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-sm text-gray-700">{cls.name} <span className="text-xs text-gray-500">({cls.academicYear})</span></span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {errors.classes && (
            <p className="mt-2 text-sm text-red-600">{errors.classes}</p>
          )}
        </div>
      </div>

      <div className="mt-6 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editSubject ? "Updating..." : "Creating..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editSubject ? "Update Subject" : "Create Subject"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   MAIN SETTINGS COMPONENT (FULLY FUNCTIONAL)
   ============================== */
const Settings = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const curriculumReturn = location.state?.curriculumReturn;
  const createAcademicYearRequested = searchParams.get('action') === 'create-academic-year';
  const createSubjectRequested = searchParams.get('action') === 'create-subject';
  const [activeTab, setActiveTab] = useState<
    "users" | "roles" | "classes" | "academic" | "system" | "audit" | "subscription"
  >("users");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive" | "suspended">("all");
  const [roleFilter, setRoleFilter] = useState<"all" | SchoolInternalRole>("all");
  const [showUserModal, setShowUserModal] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [showAcademicModal, setShowAcademicModal] = useState(false);
  const [showRolePermissionsModal, setShowRolePermissionsModal] = useState(false);
  const [showClassModal, setShowClassModal] = useState(false);
  const [showSubjectModal, setShowSubjectModal] = useState(false);
  const [editUser, setEditUser] = useState<User | null>(null);
  const [editAcademicYear, setEditAcademicYear] = useState<AcademicYear | null>(null);
  const [editClass, setEditClass] = useState<ClassConfig | null>(null);
  const [editSubject, setEditSubject] = useState<SubjectConfig | null>(null);
  const [selectedRole, setSelectedRole] = useState<{ name: string; permissions: string[] } | null>(null);

  // Users State
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);

  // Academic Years State
  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([]);

  // System Config State
  const [systemConfig, setSystemConfig] = useState<SystemConfig>({
    schoolName: "",
    schoolCode: "",
    address: "",
    phone: "",
    email: "",
    sessionTimeout: 30,
    maxLoginAttempts: 3,
    passwordExpiryDays: 90,
    enableMFA: false,
    enableBiometric: false,
  });
  const [currentSchoolId, setCurrentSchoolId] = useState<string | null>(null);

  // Notification Settings State
  const [notificationSettings, setNotificationSettings] = useState<NotificationSetting[]>([]);
  const [originalNotificationSettings, setOriginalNotificationSettings] = useState<NotificationSetting[]>([]);
  const [notificationSettingsChanged, setNotificationSettingsChanged] = useState(false);

  // Classes State
  const [classes, setClasses] = useState<ClassConfig[]>([]);

  // Subjects State
  const [subjects, setSubjects] = useState<SubjectConfig[]>([]);

  // Role Permissions State
  const [rolePermissions, setRolePermissions] = useState<Record<string, string[]>>({
    Principal: [],
    "Vice Principal": [],
    "Class Teacher": [],
    "Subject Teacher": [],
    Accountant: [],
    Librarian: [],
    "IT Admin": [],
    "Career Counselor": [],
  });

  useEffect(() => {
    if (createSubjectRequested) { setActiveTab('classes'); setEditSubject(null); setShowSubjectModal(true); }
  }, [createSubjectRequested]);
  useEffect(() => {
    if (createAcademicYearRequested) { setActiveTab('academic'); setEditAcademicYear(null); setShowAcademicModal(true); }
  }, [createAcademicYearRequested]);
  const closeAcademicYearModal = () => {
    setShowAcademicModal(false); setEditAcademicYear(null);
    if (createAcademicYearRequested && curriculumReturn) {
      navigate('/school-admin/academics/curriculum', { replace: true, state: { curriculumSelection: curriculumReturn } });
    } else if (createAcademicYearRequested) {
      const next = new URLSearchParams(searchParams); next.delete('action'); setSearchParams(next, { replace: true });
    }
  };
  const closeSubjectModal = () => {
    setShowSubjectModal(false); setEditSubject(null);
    if (createSubjectRequested && curriculumReturn) {
      navigate('/school-admin/academics/curriculum', { replace: true, state: { curriculumSelection: curriculumReturn } });
    } else if (createSubjectRequested) {
      const next = new URLSearchParams(searchParams); next.delete('action'); setSearchParams(next, { replace: true });
    }
  };

  // Fetch current school ID and data
  useEffect(() => {
    fetchCurrentSchool();
  }, []);

  useEffect(() => {
    if (currentSchoolId) {
      fetchSchoolEducators();
      void fetchSchoolClasses().catch(() => toast.error("Could not load classes."));
      fetchAcademicYears();
      fetchSubjects();
      fetchRolePermissions();
      fetchNotificationSettings();
    }
  }, [currentSchoolId]);

  const fetchCurrentSchool = async () => {
    try {
      setLoading(true);

      const schoolResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchCurrentSchool',
      });
      const { schoolId, systemConfig: sysCfg } = schoolResp.data || {};

      if (!schoolId) {
        logger.error('Could not find school for user');
        return;
      }

      setCurrentSchoolId(schoolId);

      if (sysCfg) {
        setSystemConfig(sysCfg);
      }
    } catch (error) {
      logger.error('Error in fetchCurrentSchool', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchSchoolEducators = async () => {
    if (!currentSchoolId) return;

    try {
      const eduResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchSchoolEducators',
        schoolId: currentSchoolId,
      });
      const data = eduResp.data || [];

      const mappedUsers: User[] = data.map((educator: any) => ({
        id: educator.id,
        name: `${educator.first_name || ""} ${educator.last_name || ""}`.trim() || "Unknown",
        email: educator.email || "",
        role: mapEducatorRoleToUserRole(educator.role),
        status: mapAccountStatusToUserStatus(educator.account_status),
        lastLogin: "N/A",
        permissions: educator.metadata?.permissions || getRolePermissions(educator.role),
        createdAt: educator.created_at ? new Date(educator.created_at).toLocaleDateString() : "",
      }));

      setUsers(mappedUsers);
    } catch (error) {
      logger.error('Error in fetchSchoolEducators', error);
    }
  };

  const fetchSchoolClasses = async () => {
    if (!currentSchoolId) return;

    try {
      const clsResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchSchoolClasses',
        schoolId: currentSchoolId,
      });
      const data = clsResp.data || [];

      const mappedClasses = data.map(classFromRecord);

      setClasses(mappedClasses);
    } catch (error) {
      logger.error('Error in fetchSchoolClasses', error);
      throw error;
    }
  };

  const fetchAcademicYears = async () => {
    if (!currentSchoolId) return;

    try {
      const yearResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchAcademicYears',
        schoolId: currentSchoolId,
      });
      const data = yearResp.data || [];

      const mappedYears: AcademicYear[] = data.map((year: any) => {
        const start = new Date(year.start_date);
        const end = new Date(year.end_date);
        const today = new Date();
        const totalDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
        const daysElapsed = today > start ? Math.ceil((today.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) : 0;

        return {
          id: year.id,
          year: year.year,
          startDate: year.start_date,
          endDate: year.end_date,
          isActive: year.is_current || false,
          totalDays,
          daysElapsed: Math.min(daysElapsed, totalDays),
        };
      });

      setAcademicYears(mappedYears);
    } catch (error) {
      logger.error('Error in fetchAcademicYears', error);
    }
  };

  const fetchSubjects = async () => {
    if (!currentSchoolId) return;

    try {
      const subjResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchSubjects',
        schoolId: currentSchoolId,
      });
      const data = subjResp.data || [];

      const subjectsWithClasses = data.map(subjectFromRecord);

      setSubjects(subjectsWithClasses);
    } catch (error) {
      logger.error('Error in fetchSubjects', error);
    }
  };

  // Fetch role permissions from user_settings
  const fetchRolePermissions = async () => {
    if (!currentSchoolId) return;

    try {
      const permResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchRolePermissions',
      });
      const rolePerms = permResp.data;

      if (rolePerms) {
        // One-time backfill for existing schools created before online_sessions_create existed
        const principalPerms = Array.isArray(rolePerms.Principal) ? rolePerms.Principal : null;
        if (principalPerms && !principalPerms.includes('online_sessions_create')) {
          const nextPerms: Record<string, string[]> = { ...rolePerms };
          for (const roleKey of ['Principal', 'Vice Principal', 'Class Teacher']) {
            if (Array.isArray(nextPerms[roleKey]) && !nextPerms[roleKey].includes('online_sessions_create')) {
              nextPerms[roleKey] = [...nextPerms[roleKey], 'online_sessions_create'];
            }
          }
          setRolePermissions(nextPerms);
          await saveRolePermissionsToDb(nextPerms);
        } else {
          setRolePermissions(rolePerms);
        }
      } else {
        const defaultPermissions = {
          Principal: ["learner_view", "learner_create", "learner_edit", "learner_delete", "attendance_mark", "attendance_edit", "exam_create", "exam_marks", "exam_publish", "fee_view", "fee_collect", "library_issue", "career_view", "career_counsel", "online_sessions_create", "settings_manage"],
          "Vice Principal": ["learner_view", "learner_create", "learner_edit", "attendance_mark", "attendance_edit", "exam_create", "exam_marks", "exam_publish", "career_view", "career_counsel", "online_sessions_create", "settings_manage"],
          "Class Teacher": ["learner_view", "attendance_mark", "exam_marks", "career_view", "career_counsel", "online_sessions_create"],
          "Subject Teacher": ["learner_view", "exam_marks", "career_view"],
          Accountant: ["fee_view", "fee_collect"],
          Librarian: ["library_issue"],
          "IT Admin": ["learner_view", "settings_manage"],
          "Career Counselor": ["learner_view", "career_view", "career_counsel"],
        };
        setRolePermissions(defaultPermissions);
        await saveRolePermissionsToDb(defaultPermissions);
      }
    } catch (error) {
      logger.error('Error in fetchRolePermissions', error);
    }
  };

  const saveRolePermissionsToDb = async (permissions: Record<string, string[]>) => {
    try {
      await apiPost('/school-admin/settings', {
        action: 'saveRolePermissions',
        permissions,
      });
    } catch (error) {
      logger.error('Error in saveRolePermissionsToDb', error);
    }
  };

  const fetchNotificationSettings = async () => {
    if (!currentSchoolId) return;

    try {
      const notifResp: any = await apiPost('/school-admin/settings', {
        action: 'fetchNotificationSettings',
      });
      const settings = notifResp.data;

      if (settings) {
        setNotificationSettings(settings);
        setOriginalNotificationSettings(JSON.parse(JSON.stringify(settings)));
        setNotificationSettingsChanged(false);
      } else {
        const defaultSettings: NotificationSetting[] = [
          { id: "1", label: "Attendance Alerts", description: "Notify parents when learner is absent", enabled: true },
          { id: "2", label: "Fee Reminders", description: "Send fee payment reminders before due date", enabled: true },
          { id: "3", label: "Exam Notifications", description: "Alert learners and parents about upcoming exams", enabled: true },
          { id: "4", label: "Result Publishing", description: "Notify when exam results are published", enabled: true },
          { id: "5", label: "Career Updates", description: "Send career assessment and recommendation updates", enabled: false },
        ];
        setNotificationSettings(defaultSettings);
        setOriginalNotificationSettings(JSON.parse(JSON.stringify(defaultSettings)));
        setNotificationSettingsChanged(false);
        await saveNotificationSettingsToDb(defaultSettings);
      }
    } catch (error) {
      logger.error('Error in fetchNotificationSettings', error);
    }
  };

  const saveNotificationSettingsToDb = async (settings: NotificationSetting[]) => {
    try {
      await apiPost('/school-admin/settings', {
        action: 'saveNotificationSettings',
        settings,
      });
    } catch (error) {
      logger.error('Error in saveNotificationSettingsToDb', error);
    }
  };

  // Helper function to format table names
  const formatTableName = (name: string): string => {
    if (!name) return "System";

    // Common table name mappings
    const tableNameMap: Record<string, string> = {
      courses: "Course Management",
      learners: "Learner Management",
      school_educators: "Educator Management",
      school_classes: "Class Management",
      curriculum_subjects: "Subject Management",
      curriculums: "Curriculum Management",
      lesson_plans: "Lesson Plans",
      attendance_records: "Attendance",
      assignments: "Assignments",
      timetables: "Timetable",
      users: "User Management",
      schools: "School Settings",
    };

    // Check if we have a mapping
    if (tableNameMap[name.toLowerCase()]) {
      return tableNameMap[name.toLowerCase()];
    }

    // Otherwise, format the name
    return name
      .split("_")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" ");
  };

  // Helper functions
  const mapEducatorRoleToUserRole = (role: string): SchoolInternalRole => {
    const roleMap: Record<string, SchoolInternalRole> = {
      school_admin: "school_admin",
      principal: "principal",
      vice_principal: "vice_principal",
      class_teacher: "class_teacher",
      subject_teacher: "subject_teacher",
      it_admin: "it_admin",
    };
    return roleMap[role] || "subject_teacher";
  };

  const mapAccountStatusToUserStatus = (status: string): "active" | "inactive" | "suspended" => {
    if (status === "active") return "active";
    if (status === "suspended") return "suspended";
    return "inactive";
  };

  const getRolePermissions = (role: string): string[] => {
    const permissionsMap: Record<string, string[]> = {
      principal: ["learner_view", "learner_create", "learner_edit", "learner_delete", "attendance_mark", "exam_publish", "settings_manage"],
      vice_principal: ["learner_view", "learner_create", "attendance_mark", "exam_marks"],
      class_teacher: ["learner_view", "attendance_mark", "exam_marks"],
      subject_teacher: ["learner_view", "exam_marks"],
      school_admin: ["learner_view", "learner_create", "settings_manage"],
      it_admin: ["settings_manage"],
    };
    return permissionsMap[role] || [];
  };

  // Filtered Users
  const filteredUsers = users.filter((user) => {
    const matchesSearch =
      user.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      user.email.toLowerCase().includes(searchQuery.toLowerCase()) ||
      user.role.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus = statusFilter === "all" || user.status === statusFilter;
    const matchesRole = roleFilter === "all" || user.role === roleFilter;

    return matchesSearch && matchesStatus && matchesRole;
  });

  // User Handlers
  const handleAddUser = () => {
    setEditUser(null);
    setShowUserModal(true);
  };

  const handleEditUser = (user: User) => {
    setEditUser(user);
    setShowUserModal(true);
  };

  const handleDeleteUser = (userId: string) => {
    if (confirm("Are you sure you want to delete this user? This action cannot be undone.")) {
      setUsers(users.filter((u) => u.id !== userId));
    }
  };

  const handleSaveUser = async (user: User) => {
    try {
      if (editUser) {
        await apiPost('/school-admin/settings', {
          action: 'updateEducator',
          id: user.id,
          firstName: user.name.split(" ")[0],
          lastName: user.name.split(" ").slice(1).join(" "),
          email: user.email,
          role: user.role,
          accountStatus: user.status,
          permissions: user.permissions,
        });

        setUsers(users.map((u) => (u.id === user.id ? user : u)));
        toast.success("User updated successfully");
      } else {
        toast.error("Creating new users requires additional setup. Please use the user management system.");
      }
    } catch (error) {
      logger.error('Error saving user', error);
      toast.error("Failed to save user");
    }
  };

  const handleToggleUserStatus = async (userId: string) => {
    const user = users.find((u) => u.id === userId);
    if (!user) return;

    const newStatus = user.status === "active" ? "inactive" : "active";

    try {
      await apiPost('/school-admin/settings', {
        action: 'toggleUserStatus',
        id: userId,
        accountStatus: newStatus,
      });

      setUsers(users.map((u) => {
        if (u.id === userId) {
          return { ...u, status: newStatus };
        }
        return u;
      }));
      toast.success(`User status updated to ${newStatus}`);
    } catch (error) {
      logger.error('Error in handleToggleUserStatus', error);
      toast.error("Failed to update user status");
    }
  };

  // Academic Year Handlers
  const handleAddAcademicYear = () => {
    setEditAcademicYear(null);
    setShowAcademicModal(true);
  };

  const handleEditAcademicYear = (year: AcademicYear) => {
    setEditAcademicYear(year);
    setShowAcademicModal(true);
  };

  const handleSaveAcademicYear = async (year: AcademicYear) => {
    if (!currentSchoolId) throw new Error('Wait for your school to load.');

    try {
      if (editAcademicYear) {
        await apiPost('/school-admin/settings', {
          action: 'updateAcademicYear',
          id: year.id,
          year: year.year,
          startDate: year.startDate,
          endDate: year.endDate,
        });

        setAcademicYears(academicYears.map((y) => (y.id === year.id ? year : y)));
        toast.success("Academic year updated successfully");
      } else {
        const createResp: any = await apiPost('/school-admin/settings', {
          action: 'createAcademicYear',
          schoolId: currentSchoolId,
          year: year.year,
          startDate: year.startDate,
          endDate: year.endDate,
        });

        setAcademicYears([...academicYears, { ...year, id: createResp.data.id }]);
        toast.success("Academic year created successfully");
      }
      setShowAcademicModal(false); setEditAcademicYear(null);
      if (createAcademicYearRequested && curriculumReturn) {
        navigate('/school-admin/academics/curriculum', { replace: true,
          state: { curriculumSelection: { ...curriculumReturn, academicYear: year.year } } });
      } else if (createAcademicYearRequested) {
        const next = new URLSearchParams(searchParams); next.delete('action'); setSearchParams(next, { replace: true });
      }
    } catch (error) {
      logger.error('Error saving academic year', error);
      throw error;
    }
  };

  const handleActivateAcademicYear = async (yearId: string) => {
    if (!currentSchoolId) return;

    try {
      await apiPost('/school-admin/settings', {
        action: 'activateAcademicYear',
        schoolId: currentSchoolId,
        yearId,
      });

      setAcademicYears(academicYears.map((y) => ({
        ...y,
        isActive: y.id === yearId,
      })));
      toast.success("Academic year activated successfully");
    } catch (error) {
      logger.error('Error in handleActivateAcademicYear', error);
      toast.error("Failed to activate academic year");
    }
  };

  const handleDeleteAcademicYear = async (yearId: string) => {
    if (!confirm("Are you sure you want to delete this academic year?")) return;

    try {
      await apiPost('/school-admin/settings', {
        action: 'deleteAcademicYear',
        id: yearId,
      });

      setAcademicYears(academicYears.filter((y) => y.id !== yearId));
      toast.success("Academic year deleted successfully");
    } catch (error) {
      logger.error('Error in handleDeleteAcademicYear', error);
      toast.error("Failed to delete academic year");
    }
  };

  // Notification Handler
  const handleToggleNotification = (notifId: string) => {
    const updatedSettings = notificationSettings.map((n) => {
      if (n.id === notifId) {
        return { ...n, enabled: !n.enabled };
      }
      return n;
    });

    setNotificationSettings(updatedSettings);
    setNotificationSettingsChanged(true);
  };

  const handleSaveNotificationSettings = async () => {
    await saveNotificationSettingsToDb(notificationSettings);
    setOriginalNotificationSettings(JSON.parse(JSON.stringify(notificationSettings)));
    setNotificationSettingsChanged(false);
  };

  const handleCancelNotificationSettings = () => {
    setNotificationSettings(JSON.parse(JSON.stringify(originalNotificationSettings)));
    setNotificationSettingsChanged(false);
  };

  // Role Permissions Handlers
  const handleConfigureRole = (roleName: string) => {
    setSelectedRole({
      name: roleName,
      permissions: rolePermissions[roleName] || [],
    });
    setShowRolePermissionsModal(true);
  };

  const handleSaveRolePermissions = async (permissions: string[]) => {
    if (selectedRole) {
      const updatedPermissions = {
        ...rolePermissions,
        [selectedRole.name]: permissions,
      };
      setRolePermissions(updatedPermissions);

      // Save to database
      await saveRolePermissionsToDb(updatedPermissions);
    }
  };

  // Class Handlers
  const handleAddClass = () => {
    setEditClass(null);
    setShowClassModal(true);
  };

  const handleEditClass = (cls: ClassConfig) => {
    setEditClass(cls);
    setShowClassModal(true);
  };

  const handleSaveClass = async (cls: ClassConfig) => {
    if (!currentSchoolId) throw new Error('Wait for the school to load.');
    const result = await apiPost<{ data: any[] }>('/school-admin/settings', {
      action: editClass ? 'updateClass' : 'createClass', id: editClass?.id, schoolId: currentSchoolId,
      classConfig: { name: cls.baseName, grade: cls.grade, academicYear: cls.academicYear, sections: cls.sections, capacity: cls.capacity },
    });
    const saved = result.data.map(classFromRecord);
    setClasses(previous => [...previous.filter(c => !saved.some((item: ClassConfig) => item.id === c.id)), ...saved]);
    toast.success(editClass ? 'Class updated successfully' : 'Class created successfully');
  };

  const handleDeleteClass = async (classId: string) => {
    if (!confirm("Are you sure you want to delete this class? This will affect associated subjects.")) return;

    try {
      await apiPost('/school-admin/settings', {
        action: 'deleteClass',
        id: classId,
      });

      setClasses(previous => previous.filter(c => c.id !== classId));
      setSubjects(previous => previous.map(subject => ({ ...subject, classes: subject.classes.filter(id => id !== classId) })));
      toast.success("Class deleted successfully");
    } catch (error) {
      logger.error('Error in handleDeleteClass', error);
      toast.error(error instanceof Error ? error.message : "Failed to delete class");
    }
  };

  const classAcademicYears = useMemo(() => [...new Set([...academicYears.map(y => y.year), ...classes.map(c => c.academicYear)].filter(Boolean))].sort().reverse(), [academicYears, classes]);

  // Subject Handlers
  const handleAddSubject = () => {
    setEditSubject(null);
    setShowSubjectModal(true);
  };

  const handleEditSubject = (subject: SubjectConfig) => {
    setEditSubject(subject);
    setShowSubjectModal(true);
  };

  const handleSaveSubject = async (subject: SubjectConfig) => {
    if (!currentSchoolId) throw new Error('Wait for the school to load before saving.');

    try {
      if (editSubject) {
        const updateResp: any = await apiPost('/school-admin/settings', {
          action: 'updateSubject',
          id: subject.id,
          name: subject.name,
          code: subject.code,
          type: subject.type,
          classes: subject.classes,
          description: `${subject.type} subject`,
        });

        setSubjects(previous => previous.map(item => item.id === subject.id ? subjectFromRecord(updateResp.data) : item));
        toast.success("Subject updated successfully");
      } else {
        const createResp: any = await apiPost('/school-admin/settings', {
          action: 'createSubject',
          schoolId: currentSchoolId,
          name: subject.name,
          code: subject.code,
          type: subject.type,
          classes: subject.classes,
          description: `${subject.type} subject`,
          displayOrder: subjects.length,
        });

        setSubjects(previous => [...previous, subjectFromRecord(createResp.data)]);
        toast.success("Subject created successfully");
        if (createSubjectRequested && curriculumReturn) {
          navigate('/school-admin/academics/curriculum', { replace: true,
            state: { curriculumSelection: { ...curriculumReturn, subject: createResp.data.name } },
          });
        }
      }
      setShowSubjectModal(false); setEditSubject(null);
      if (createSubjectRequested && !curriculumReturn) {
        const next = new URLSearchParams(searchParams); next.delete('action'); setSearchParams(next, { replace: true });
      }
    } catch (error) {
      logger.error('Error saving subject', error);
      throw error;
    }
  };

  const handleDeleteSubject = async (subjectId: string) => {
    if (!confirm("Are you sure you want to delete this subject? This may affect existing curriculums.")) return;

    try {
      await apiPost('/school-admin/settings', {
        action: 'deleteSubject',
        id: subjectId,
      });

      setSubjects(subjects.filter((s) => s.id !== subjectId));
      toast.success("Subject deleted successfully");
    } catch (error) {
      logger.error('Error deleting subject', error);
      toast.error(error instanceof Error ? error.message : "Failed to delete subject");
    }
  };

  // Export Handlers
  const handleExportUsers = () => {
    const csv = [
      ["Name", "Email", "Role", "Status", "Permissions", "Last Login", "Created At"],
      ...filteredUsers.map((u) => [
        u.name,
        u.email,
        u.role,
        u.status,
        u.permissions.length.toString(),
        u.lastLogin,
        u.createdAt,
      ]),
    ]
      .map((row) => row.join(","))
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `users-export-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
  };

  // Helper Functions
  const getRoleBadgeColor = (role: SchoolInternalRole) => {
    const colors: Partial<Record<SchoolInternalRole, string>> = {
      school_admin: "bg-violet-100 text-violet-700 border-violet-300",
      principal: "bg-purple-100 text-purple-700 border-purple-300",
      vice_principal: "bg-indigo-100 text-indigo-700 border-indigo-300",
      class_teacher: "bg-blue-100 text-blue-700 border-blue-300",
      subject_teacher: "bg-cyan-100 text-cyan-700 border-cyan-300",
      accountant: "bg-green-100 text-green-700 border-green-300",
      librarian: "bg-amber-100 text-amber-700 border-amber-300",
      it_admin: "bg-red-100 text-red-700 border-red-300",
      career_counselor: "bg-pink-100 text-pink-700 border-pink-300",
    };
    return colors[role] ?? "bg-gray-100 text-gray-700 border-gray-300";
  };

  const getRoleDisplayName = (role: SchoolInternalRole): string => {
    const displayNames: Partial<Record<SchoolInternalRole, string>> = {
      school_admin: "School Admin",
      principal: "Principal",
      vice_principal: "Vice Principal",
      class_teacher: "Class Teacher",
      subject_teacher: "Subject Teacher",
      accountant: "Accountant",
      librarian: "Librarian",
      it_admin: "IT Admin",
      career_counselor: "Career Counselor",
    };
    return displayNames[role] || role.replace("_", " ").toUpperCase();
  };

  const getStatusBadgeColor = (status: string) => {
    const colors: Record<string, string> = {
      active: "bg-green-100 text-green-700 border-green-300",
      inactive: "bg-gray-100 text-gray-700 border-gray-300",
      suspended: "bg-red-100 text-red-700 border-red-300",
    };
    return colors[status];
  };

  const tabs = [
    { id: "users" as const, label: "User Management", icon: UserGroupIcon },
    { id: "roles" as const, label: "Roles & Permissions", icon: ShieldCheckIcon },
    { id: "classes" as const, label: "Classes & Subjects", icon: AcademicCapIcon },
    { id: "academic" as const, label: "Academic Year", icon: CalendarDaysIcon },
    { id: "system" as const, label: "System Config", icon: Cog6ToothIcon },
    { id: "subscription" as const, label: "Subscription", icon: CreditCardIcon },
  ];

  const stats = [
    { label: "Total Users", value: users.length, icon: UserGroupIcon, color: "blue" as const },
    {
      label: "Active Users",
      value: users.filter((u) => u.status === "active").length,
      icon: CheckIcon,
      color: "green" as const,
    },
    {
      label: "Inactive Users",
      value: users.filter((u) => u.status === "inactive").length,
      icon: XMarkIcon,
      color: "amber" as const,
    },
    {
      label: "Suspended",
      value: users.filter((u) => u.status === "suspended").length,
      icon: ExclamationTriangleIcon,
      color: "red" as const,
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-50">
        <div className="text-center">
          <ArrowPathIcon className="h-12 w-12 text-indigo-600 animate-spin mx-auto mb-4" />
          <p className="text-gray-600">Loading settings...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-6 py-4 flex-shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center h-10 w-10 bg-indigo-100 rounded-lg">
              <Cog6ToothIcon className="h-5 w-5 text-indigo-600" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900">Settings</h1>
              <p className="text-xs text-gray-600">
                Manage users, permissions, and system configuration
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowConfigModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm font-medium"
          >
            <BuildingOfficeIcon className="h-4 w-4" />
            School Info
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="px-6 py-4 bg-white border-b border-gray-200">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {stats.map((stat) => (
            <StatsCard key={stat.label} {...stat} />
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white border-b border-gray-200 px-6 flex-shrink-0">
        <div className="flex gap-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${activeTab === tab.id
                ? "border-indigo-600 text-indigo-600"
                : "border-transparent text-gray-600 hover:text-gray-900 hover:border-gray-300"
                }`}
            >
              <tab.icon className="h-4 w-4" />
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {activeTab === "users" && (
          <div className="space-y-4">
            {/* Actions Bar */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex-1 w-full max-w-md">
                <SearchBar
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder="Search users by name, email, or role..."
                />
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as any)}
                  className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="all">All Status</option>
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="suspended">Suspended</option>
                </select>
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as any)}
                  className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="all">All Roles</option>
                  <option value="principal">Principal</option>
                  <option value="vice_principal">Vice Principal</option>
                  <option value="class_teacher">Class Teacher</option>
                  <option value="subject_teacher">Subject Teacher</option>
                  <option value="accountant">Accountant</option>
                  <option value="librarian">Librarian</option>
                  <option value="it_admin">IT Admin</option>
                  <option value="career_counselor">Career Counselor</option>
                </select>
                <button
                  onClick={handleExportUsers}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm font-medium"
                >
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  Export
                </button>
                {/* Add User button hidden - users are managed through educator creation flow */}
              </div>
            </div>

            {/* Users Table */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200">
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        User
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Role
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Status
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Last Login
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Permissions
                      </th>
                      <th className="px-6 py-3 text-right text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-6 py-12 text-center">
                          <UserGroupIcon className="h-12 w-12 text-gray-300 mx-auto mb-3" />
                          <h3 className="text-sm font-semibold text-gray-900 mb-1">
                            No users found
                          </h3>
                          <p className="text-xs text-gray-500">
                            Try adjusting your search or filters
                          </p>
                        </td>
                      </tr>
                    ) : (
                      filteredUsers.map((user) => (
                        <tr key={user.id} className="hover:bg-gray-50 transition-colors">
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-3">
                              <div className="h-10 w-10 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold text-sm shadow-sm">
                                {user.name
                                  .split(" ")
                                  .map((n) => n[0])
                                  .join("")
                                  .toUpperCase()
                                  .slice(0, 2)}
                              </div>
                              <div>
                                <p className="text-sm font-medium text-gray-900">
                                  {user.name}
                                </p>
                                <p className="text-xs text-gray-500">{user.email}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${getRoleBadgeColor(
                                user.role
                              )}`}
                            >
                              {getRoleDisplayName(user.role)}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${getStatusBadgeColor(
                                user.status
                              )}`}
                            >
                              {user.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-1.5 text-xs text-gray-600">
                              <ClockIcon className="h-3.5 w-3.5" />
                              {user.lastLogin}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span className="text-xs text-gray-600">
                              {user.permissions.length} permission
                              {user.permissions.length !== 1 ? "s" : ""}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleEditUser(user)}
                                className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                                title="Edit User"
                              >
                                <PencilSquareIcon className="h-4 w-4" />
                              </button>
                              {/* Delete button hidden - users should be managed through educator management */}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === "roles" && (
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
            <div className="mb-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-2">
                Role-Based Access Control (RBAC)
              </h2>
              <p className="text-sm text-gray-600">
                Define permissions for each role in the system
              </p>
            </div>

            <div className="space-y-4">
              {[
                {
                  role: "Principal",
                  description: "Full system access and administrative control",
                  permissions: 15,
                  color: "purple",
                },
                {
                  role: "Vice Principal",
                  description: "Academic authority with limited admin access",
                  permissions: 12,
                  color: "indigo",
                },
                {
                  role: "Class Teacher",
                  description: "Attendance and academic management for assigned classes",
                  permissions: 8,
                  color: "blue",
                },
                {
                  role: "Subject Teacher",
                  description: "Subject teaching and assessment management",
                  permissions: 6,
                  color: "cyan",
                },
                {
                  role: "Accountant",
                  description: "Finance and fee workflow management",
                  permissions: 4,
                  color: "green",
                },
                {
                  role: "Librarian",
                  description: "Library operations and inventory management",
                  permissions: 3,
                  color: "amber",
                },
                {
                  role: "IT Admin",
                  description: "System access and configuration management",
                  permissions: 10,
                  color: "red",
                },
                {
                  role: "Career Counselor",
                  description: "Career module and learner guidance access",
                  permissions: 5,
                  color: "pink",
                },
              ].map((roleInfo) => (
                <div
                  key={roleInfo.role}
                  className="flex items-center justify-between p-4 border border-gray-200 rounded-lg hover:border-indigo-300 hover:shadow-sm transition-all"
                >
                  <div className="flex items-center gap-4">
                    <div className="h-12 w-12 rounded-lg bg-gray-100 flex items-center justify-center">
                      <ShieldCheckIcon className="h-6 w-6 text-gray-600" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-gray-900">
                        {roleInfo.role}
                      </h3>
                      <p className="text-xs text-gray-600">{roleInfo.description}</p>
                      <p className="text-xs text-gray-500 mt-1">
                        {rolePermissions[roleInfo.role]?.length || 0} permissions assigned
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => handleConfigureRole(roleInfo.role)}
                    className="px-4 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                  >
                    Configure
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "classes" && (
          <div className="space-y-6">
            {/* Classes Section */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-2">
                    Class Configuration
                  </h2>
                  <p className="text-sm text-gray-600">
                    Manage classes, sections, and capacity
                  </p>
                </div>
                <button
                  onClick={handleAddClass}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium"
                >
                  <PlusCircleIcon className="h-4 w-4" />
                  Add Class
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {classes.map((cls) => (
                  <div
                    key={cls.id}
                    className="border border-gray-200 rounded-lg p-4 hover:border-indigo-300 hover:shadow-sm transition-all"
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <h3 className="text-sm font-semibold text-gray-900">
                          {cls.name}
                        </h3>
                        <p className="text-xs text-gray-600 mt-1">
                          {cls.sections.length} section{cls.sections.length !== 1 ? "s" : ""} • Capacity: {cls.capacity}
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleEditClass(cls)}
                          className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                          title="Edit Class"
                        >
                          <PencilSquareIcon className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteClass(cls.id)}
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete Class"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="mr-2 py-1 text-xs text-gray-500">{cls.academicYear}</span>
                      {cls.sections.map((section) => (
                        <span
                          key={section}
                          className="inline-flex items-center px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs font-medium"
                        >
                          {section}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Subjects Section */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-2">
                    Subject Configuration
                  </h2>
                  <p className="text-sm text-gray-600">
                    Manage subjects, codes, and class assignments
                  </p>
                </div>
                <button
                  onClick={handleAddSubject}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium"
                >
                  <PlusCircleIcon className="h-4 w-4" />
                  Add Subject
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200">
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Subject
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Code
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Type
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Classes
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-700 uppercase tracking-wider">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {subjects.map((subject) => (
                      <tr key={subject.id} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3 text-sm font-medium text-gray-900">
                          {subject.name}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600 font-mono">
                          {subject.code}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${subject.type === "core"
                              ? "bg-blue-100 text-blue-700 border-blue-300"
                              : subject.type === "elective"
                                ? "bg-purple-100 text-purple-700 border-purple-300"
                                : "bg-green-100 text-green-700 border-green-300"
                              }`}
                          >
                            {subject.type.toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600">
                          {subject.isShared ? "Shared subject" : subject.classes.map(id => classes.find(c => c.id === id)).filter(Boolean).map(c => `${c!.name} (${c!.academicYear})`).join(", ") || "No classes assigned"}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              disabled={subject.isShared}
                              onClick={() => handleEditSubject(subject)}
                              className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                              title={subject.isShared ? "Shared subject: read only" : "Edit Subject"}
                            >
                              <PencilSquareIcon className="h-4 w-4" />
                            </button>
                            <button
                              disabled={subject.isShared}
                              onClick={() => handleDeleteSubject(subject.id)}
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title={subject.isShared ? "Shared subject: read only" : "Delete Subject"}
                            >
                              <TrashIcon className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === "academic" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Academic Year Management
                </h2>
                <p className="text-sm text-gray-600">
                  Configure academic year settings and session dates
                </p>
              </div>
              <button
                onClick={handleAddAcademicYear}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium"
              >
                <PlusCircleIcon className="h-4 w-4" />
                Add Academic Year
              </button>
            </div>

            <div className="space-y-4">
              {academicYears.map((year) => (
                <div
                  key={year.id}
                  className={`p-4 border rounded-lg ${year.isActive
                    ? "bg-green-50 border-green-200"
                    : "bg-white border-gray-200"
                    }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div
                        className={`h-10 w-10 rounded-lg flex items-center justify-center ${year.isActive ? "bg-green-100" : "bg-gray-100"
                          }`}
                      >
                        {year.isActive ? (
                          <CheckIcon className="h-5 w-5 text-green-600" />
                        ) : (
                          <CalendarDaysIcon className="h-5 w-5 text-gray-600" />
                        )}
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-gray-900">
                          {year.year} {year.isActive && "(Current)"}
                        </h3>
                        <p className="text-xs text-gray-600">
                          {new Date(year.startDate).toLocaleDateString()} -{" "}
                          {new Date(year.endDate).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {!year.isActive && (
                        <button
                          onClick={() => handleActivateAcademicYear(year.id)}
                          className="px-3 py-1.5 text-xs font-medium text-green-600 hover:bg-green-50 rounded-lg transition-colors"
                        >
                          Activate
                        </button>
                      )}
                      <button
                        onClick={() => handleEditAcademicYear(year)}
                        className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                      >
                        <PencilSquareIcon className="h-4 w-4" />
                      </button>
                      {!year.isActive && (
                        <button
                          onClick={() => handleDeleteAcademicYear(year.id)}
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  {year.isActive && (
                    <div className="grid grid-cols-3 gap-4 text-center">
                      <div className="p-3 bg-white rounded-lg border border-green-200">
                        <p className="text-xs text-gray-600 mb-1">Total Days</p>
                        <p className="text-lg font-bold text-gray-900">{year.totalDays}</p>
                      </div>
                      <div className="p-3 bg-white rounded-lg border border-green-200">
                        <p className="text-xs text-gray-600 mb-1">Days Elapsed</p>
                        <p className="text-lg font-bold text-gray-900">{year.daysElapsed}</p>
                      </div>
                      <div className="p-3 bg-white rounded-lg border border-green-200">
                        <p className="text-xs text-gray-600 mb-1">Days Remaining</p>
                        <p className="text-lg font-bold text-gray-900">
                          {year.totalDays - year.daysElapsed <= 0
                            ? "Completed"
                            : year.totalDays - year.daysElapsed}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "system" && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 mb-2">
                    System Configuration
                  </h2>
                  <p className="text-sm text-gray-600">
                    Manage system-wide settings and security policies
                  </p>
                </div>
                <button
                  onClick={() => setShowConfigModal(true)}
                  className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium inline-flex items-center gap-2"
                >
                  <PencilSquareIcon className="h-4 w-4" />
                  Edit Configuration
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div>
                    <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-3">
                      School Information
                    </h3>
                    <div className="space-y-2">
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">School Name</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.schoolName}
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">School Code</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.schoolCode}
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Phone</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.phone}
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Email</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.email}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-4">
                  <div>
                    <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-3">
                      Security Settings
                    </h3>
                    <div className="space-y-2">
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Session Timeout</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.sessionTimeout} minutes
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Max Login Attempts</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.maxLoginAttempts}
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Password Expiry</span>
                        <span className="text-sm font-medium text-gray-900">
                          {systemConfig.passwordExpiryDays} days
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Multi-Factor Auth</span>
                        <span
                          className={`text-sm font-medium ${systemConfig.enableMFA ? "text-green-600" : "text-gray-400"
                            }`}
                        >
                          {systemConfig.enableMFA ? "Enabled" : "Disabled"}
                        </span>
                      </div>
                      <div className="flex justify-between py-2 border-b border-gray-100">
                        <span className="text-sm text-gray-600">Biometric Attendance</span>
                        <span
                          className={`text-sm font-medium ${systemConfig.enableBiometric
                            ? "text-green-600"
                            : "text-gray-400"
                            }`}
                        >
                          {systemConfig.enableBiometric ? "Enabled" : "Disabled"}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-semibold text-gray-900">
                  Notification Settings
                </h3>
                {notificationSettingsChanged && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCancelNotificationSettings}
                      className="px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveNotificationSettings}
                      className="px-3 py-1.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors inline-flex items-center gap-1.5"
                    >
                      <CheckIcon className="h-4 w-4" />
                      Save Changes
                    </button>
                  </div>
                )}
              </div>
              <div className="space-y-3">
                {notificationSettings.map((setting) => (
                  <label
                    key={setting.id}
                    className="flex items-center justify-between p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <BellIcon className="h-5 w-5 text-gray-400" />
                      <div>
                        <p className="text-sm font-medium text-gray-900">
                          {setting.label}
                        </p>
                        <p className="text-xs text-gray-500">{setting.description}</p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={setting.enabled}
                      onChange={() => handleToggleNotification(setting.id)}
                      className="h-5 w-5 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === "subscription" && (
          <SubscriptionSettingsSection />
        )}
      </div>

      {/* Modals */}
      <UserManagementModal
        isOpen={showUserModal}
        onClose={() => {
          setShowUserModal(false);
          setEditUser(null);
        }}
        onSaved={handleSaveUser}
        editUser={editUser}
      />

      <SystemConfigModal
        isOpen={showConfigModal}
        onClose={() => setShowConfigModal(false)}
        config={systemConfig}
        onSaved={setSystemConfig}
        schoolId={currentSchoolId}
      />

      <AcademicYearModal
        isOpen={showAcademicModal}
        onClose={closeAcademicYearModal}
        onSaved={handleSaveAcademicYear}
        editYear={editAcademicYear}
      />

      <RolePermissionsModal
        isOpen={showRolePermissionsModal}
        onClose={() => {
          setShowRolePermissionsModal(false);
          setSelectedRole(null);
        }}
        role={selectedRole?.name || ""}
        currentPermissions={selectedRole?.permissions || []}
        onSaved={handleSaveRolePermissions}
      />

      <ClassConfigModal
        isOpen={showClassModal}
        onClose={() => {
          setShowClassModal(false);
          setEditClass(null);
        }}
        onSaved={handleSaveClass}
        editClass={editClass}
        academicYears={classAcademicYears}
      />

      <SubjectConfigModal
        isOpen={showSubjectModal}
        onClose={closeSubjectModal}
        onSaved={handleSaveSubject}
        editSubject={editSubject}
        availableClasses={classes}
      />
    </div>
  );
};

export default Settings;
