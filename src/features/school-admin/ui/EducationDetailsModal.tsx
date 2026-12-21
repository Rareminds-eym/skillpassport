import React, { useState } from 'react';
import { X, User, CheckCircle, XCircle, GraduationCap } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { approveEducation, rejectEducation } from '@/shared/api/verificationService';
import type { EducationDetailsModalProps } from '../model/types';

const EducationDetailsModal: React.FC<EducationDetailsModalProps> = ({
  education,
  isOpen,
  onClose,
  onAction,
  currentUserId,
  approvalAuthority: approvalAuthorityProp,
}) => {
  const [actionLoading, setActionLoading] = useState<'approving' | 'rejecting' | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [showRejectForm, setShowRejectForm] = useState(false);

  if (!isOpen || !education) return null;

  const isPending = (education.approval_status || 'pending').toLowerCase() === 'pending';

  const getEducationTitle = () =>
    education.degree || education.level || 'Education Submission';

  const getApprovalAuthority = (): 'college_admin' | 'school_admin' => {
    if (approvalAuthorityProp === 'college_admin' || approvalAuthorityProp === 'school_admin') {
      return approvalAuthorityProp;
    }
    return education.approval_authority === 'college_admin' ? 'college_admin' : 'school_admin';
  };

  const handleApprove = async () => {
    setActionLoading('approving');
    try {
      if (!currentUserId) {
        toast.error('User not authenticated');
        return;
      }

      const approvalAuthority = getApprovalAuthority();
      const notes =
        approvalAuthority === 'college_admin'
          ? 'Approved by College Admin'
          : 'Approved by School Admin';

      const result = await approveEducation(
        education.id,
        currentUserId,
        notes,
        approvalAuthority,
      );

      toast.success(result?.message || `Education "${getEducationTitle()}" approved successfully!`);

      if (onAction) {
        try {
          const cb = onAction('approved', education);
          if (cb instanceof Promise) await cb;
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }

      onClose();
    } catch (error) {
      console.error('Error approving education:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to approve education');
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async () => {
    if (!rejectionReason.trim()) {
      toast.error('Please provide a reason for rejection');
      return;
    }

    setActionLoading('rejecting');
    try {
      if (!currentUserId) {
        toast.error('User not authenticated');
        return;
      }

      const approvalAuthority = getApprovalAuthority();
      const result = await rejectEducation(
        education.id,
        currentUserId,
        rejectionReason.trim(),
        approvalAuthority,
      );

      toast.success(result?.message || `Education "${getEducationTitle()}" rejected.`);

      if (onAction) {
        try {
          const cb = onAction('rejected', education);
          if (cb instanceof Promise) await cb;
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }

      onClose();
    } catch (error) {
      console.error('Error rejecting education:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to reject education');
    } finally {
      setActionLoading(null);
    }
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return 'Not specified';
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const getStatusBadge = (status?: string) => {
    const normalized = (status || 'pending').toLowerCase();
    const statusMap: Record<string, { label: string; className: string }> = {
      pending: { label: 'Pending Review', className: 'bg-yellow-100 text-yellow-800' },
      approved: { label: 'Approved', className: 'bg-green-100 text-green-800' },
      rejected: { label: 'Rejected', className: 'bg-red-100 text-red-800' },
    };
    return statusMap[normalized] || statusMap.pending;
  };

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-indigo-100 rounded-xl flex items-center justify-center">
              <GraduationCap className="h-5 w-5 text-indigo-600" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-gray-900">Education Verification Details</h2>
              <p className="text-sm text-gray-500">Review learner education submission</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 p-2 hover:bg-gray-100 rounded-lg transition-colors"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6">
          {/* Learner Information */}
          <div className="bg-gray-50 rounded-xl p-4">
            <h3 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
              <User className="h-5 w-5 text-blue-600" />
              Learner Information
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Learner Name</p>
                <p className="font-medium text-gray-900">{education.learner_name || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Email</p>
                <p className="font-medium text-gray-900">{education.learner_email || 'Not specified'}</p>
              </div>
            </div>
          </div>

          {/* Education Information */}
          <div className="bg-indigo-50 rounded-xl p-4 space-y-4">
            <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <GraduationCap className="h-5 w-5 text-indigo-600" />
              Education Details
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Degree / Qualification</p>
                <p className="font-medium text-gray-900">{education.degree || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Level</p>
                <p className="font-medium text-gray-900">{education.level || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Institution / University</p>
                <p className="font-medium text-gray-900">{education.university || education.school_name || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Department / Field</p>
                <p className="font-medium text-gray-900">{education.department || education.field_of_study || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Year of Passing</p>
                <p className="font-medium text-gray-900">{education.year_of_passing || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">CGPA / Grade</p>
                <p className="font-medium text-gray-900">{education.cgpa || education.grade || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Status</p>
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusBadge(education.approval_status).className}`}>
                  {getStatusBadge(education.approval_status).label}
                </span>
              </div>
              <div>
                <p className="text-sm text-gray-600">Submitted On</p>
                <p className="font-medium text-gray-900">{formatDate(education.created_at)}</p>
              </div>
            </div>
          </div>

          {/* Rejection Form */}
          {showRejectForm && (
            <div className="bg-red-50 rounded-xl p-4">
              <h3 className="text-lg font-semibold text-red-900 mb-3">Rejection Reason</h3>
              <textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="Please provide a reason for rejecting this education entry..."
                className="w-full p-3 border border-red-200 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 resize-none"
                rows={3}
              />
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="border-t border-gray-200 bg-gray-50 rounded-b-2xl">
          {!isPending && (
            <p className="px-6 pt-4 text-sm text-gray-500">
              This education entry has already been {education.approval_status}. No further action is available.
            </p>
          )}
          <div className="flex items-center justify-end gap-3 p-6">
            <button
              onClick={onClose}
              className="px-4 py-2 text-gray-600 hover:text-gray-900 hover:bg-gray-200 rounded-lg transition-colors"
            >
              Close
            </button>

            {!showRejectForm ? (
              <>
                <button
                  onClick={() => setShowRejectForm(true)}
                  disabled={!!actionLoading || !isPending}
                  className="flex items-center gap-2 px-4 py-2 text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-50"
                >
                  <XCircle className="h-4 w-4" />
                  Reject
                </button>

                <button
                  onClick={handleApprove}
                  disabled={!!actionLoading || !isPending}
                  className="flex items-center gap-2 px-4 py-2 text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors disabled:opacity-50"
                >
                  {actionLoading === 'approving' ? (
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                  ) : (
                    <CheckCircle className="h-4 w-4" />
                  )}
                  Approve Education
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    setShowRejectForm(false);
                    setRejectionReason('');
                  }}
                  className="px-4 py-2 text-gray-600 hover:text-gray-900 hover:bg-gray-200 rounded-lg transition-colors"
                >
                  Cancel
                </button>

                <button
                  onClick={handleReject}
                  disabled={!!actionLoading || !rejectionReason.trim()}
                  className="flex items-center gap-2 px-4 py-2 text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors disabled:opacity-50"
                >
                  {actionLoading === 'rejecting' ? (
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  Confirm Rejection
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default EducationDetailsModal;
