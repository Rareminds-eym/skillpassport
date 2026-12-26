import React, { useEffect, useState } from 'react';
import { X, User, Calendar, Building, CheckCircle, XCircle, Award, Link as LinkIcon, Globe, Image, Video, Upload, Eye, Check } from 'lucide-react';
import { getDocumentUrl } from '@/shared/api/fileUploadService';
import { ssoClient } from '@/shared/api/ssoClient';
import { approveCertificate, rejectCertificate } from '@/shared/api/verificationService';
import { openFile } from '@/shared/lib/openFile';
import { toast } from 'react-hot-toast';
import type { CertificateDetailsModalProps } from '../model/types';

const DOCUMENT_ACCESS_PATH = '/api/storage/document-access';

const toSafeHttpUrl = (url: unknown): string | null => {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
};

const isSameOriginDocumentAccessUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url, window.location.origin);
    return (
      parsed.origin === window.location.origin &&
      parsed.pathname === DOCUMENT_ACCESS_PATH
    );
  } catch {
    return false;
  }
};

const isStorageMediaUrl = (url: unknown): url is string => {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return false;
  if (isSameOriginDocumentAccessUrl(trimmed)) return true;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return (
      parsed.origin === window.location.origin ||
      parsed.hostname === 'storage-sp.rareminds.in' ||
      parsed.hostname.endsWith('.r2.dev')
    );
  } catch {
    return !trimmed.includes('://') && !trimmed.startsWith('//');
  }
};

const CertificateDetailsModal: React.FC<CertificateDetailsModalProps> = ({ 
  certificate, 
  isOpen, 
  onClose, 
  onAction, 
  currentUserId 
}) => {
  const [actionLoading, setActionLoading] = useState<'approving' | 'rejecting' | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const imagesKey = JSON.stringify(certificate?.gallery_images);

  useEffect(() => {
    if (!isOpen || !certificate) {
      setResolvedUrls({});
      setFailedUrls({});
      return;
    }

    const candidates = [
      certificate.gallery_cover_image,
      ...(Array.isArray(certificate.gallery_images) ? certificate.gallery_images : []),
    ].filter(isStorageMediaUrl);

    const uniqueUrls = [...new Set(candidates)];
    if (uniqueUrls.length === 0) return;

    let cancelled = false;
    const createdBlobUrls: string[] = [];

    Promise.all(
      uniqueUrls.map(async (url) => {
        try {
          const proxyUrl = isSameOriginDocumentAccessUrl(url)
            ? url
            : getDocumentUrl(url, 'inline');
          const res = await ssoClient.fetch(proxyUrl);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(blobUrl);
            return null;
          }
          createdBlobUrls.push(blobUrl);
          return { url, blobUrl };
        } catch {
          return { url, error: true };
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const nextResolved: Record<string, string> = {};
      const nextFailed: Record<string, boolean> = {};
      results.forEach((entry) => {
        if (!entry) return;
        if ('blobUrl' in entry && entry.blobUrl) nextResolved[entry.url] = entry.blobUrl;
        if ('error' in entry && entry.error) nextFailed[entry.url] = true;
      });
      if (Object.keys(nextResolved).length > 0) {
        setResolvedUrls((prev) => ({ ...prev, ...nextResolved }));
      }
      if (Object.keys(nextFailed).length > 0) {
        setFailedUrls((prev) => ({ ...prev, ...nextFailed }));
      }
    });

    return () => {
      cancelled = true;
      createdBlobUrls.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
      setResolvedUrls({});
      setFailedUrls({});
    };
  }, [isOpen, certificate?.id, certificate?.gallery_cover_image, imagesKey]);

  if (!isOpen || !certificate) return null;

  const isPending = (certificate.approval_status || 'pending').toLowerCase() === 'pending';

  // Validate and get approval authority
  const getApprovalAuthority = (): 'college_admin' | 'school_admin' => {
    const authority = certificate?.approval_authority;
    if (authority === 'college_admin' || authority === 'school_admin') {
      return authority;
    }
    // `certificates` table has no approval_authority column; infer college admin from learner org IDs
    if (certificate?.learner_college_id && !certificate?.learner_school_id) {
      return 'college_admin';
    }
    return 'school_admin'; // Default fallback
  };

  // Handle approve certificate
  const handleApprove = async () => {
    setActionLoading('approving');
    
    try {
      if (!currentUserId) {
        toast.error('User not authenticated');
        return;
      }

      const approvalAuthority = getApprovalAuthority();
      const notes = approvalAuthority === 'college_admin' 
        ? 'Approved by College Admin' 
        : 'Approved by School Admin';
      
      const result = await approveCertificate(
        certificate.id,
        currentUserId,
        notes,
        approvalAuthority
      );
      
      toast.success(result.message || `Certificate "${certificate.title}" approved successfully!`);
      
      // Call onAction and wait for parent to refresh data before closing modal
      if (onAction) {
        try {
          const result = onAction('approved', certificate);
          if (result instanceof Promise) {
            await result;
          }
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }
      
      onClose();
    } catch (error) {
      console.error('Error approving certificate:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to approve certificate');
    } finally {
      setActionLoading(null);
    }
  };

  // Handle reject certificate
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
      
      const result = await rejectCertificate(
        certificate.id,
        currentUserId,
        rejectionReason,
        approvalAuthority
      );
      
      toast.success(result.message || `Certificate "${certificate.title}" rejected.`);
      
      // Call onAction and wait for parent to refresh data before closing modal
      if (onAction) {
        try {
          const result = onAction('rejected', certificate);
          if (result instanceof Promise) {
            await result;
          }
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }
      
      onClose();
    } catch (error) {
      console.error('Error rejecting certificate:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to reject certificate');
    } finally {
      setActionLoading(null);
    }
  };

  const formatDate = (dateString?: string): string => {
    if (!dateString) return 'Not specified';
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const getStatusBadge = (status?: string): { label: string; className: string } => {
    const normalized = (status || 'pending').toLowerCase();
    if (normalized === 'approved') return { label: 'Approved', className: 'bg-green-100 text-green-800' };
    if (normalized === 'rejected') return { label: 'Rejected', className: 'bg-red-100 text-red-800' };
    return { label: 'Pending Approval', className: 'bg-yellow-100 text-yellow-800' };
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Certificate Details</h2>
            <p className="text-sm text-gray-600">Review and approve certificate submission</p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6">
          {/* Learner Information */}
          <div className="bg-blue-50 rounded-xl p-4">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <User className="h-5 w-5 text-blue-600" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900">Learner Information</h3>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Name</p>
                <p className="font-medium text-gray-900">{certificate.learner_name}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Email</p>
                <p className="font-medium text-gray-900">{certificate.learner_email}</p>
              </div>
            </div>
          </div>

          {/* Certificate Information */}
          <div className="bg-gray-50 rounded-xl p-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-gray-200 rounded-lg">
                <Award className="h-5 w-5 text-gray-600" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900">Certificate Information</h3>
            </div>
            
            <div className="space-y-4">
              <div>
                <p className="text-sm text-gray-600">Certificate Title</p>
                <p className="font-semibold text-gray-900 text-lg">{certificate.title}</p>
              </div>
              
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-gray-600">Issuing Organization</p>
                  <div className="flex items-center gap-2">
                    <Building className="h-4 w-4 text-gray-500" />
                    <p className="font-medium text-gray-900">{certificate.issuer || certificate.organization || 'Not specified'}</p>
                  </div>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Issue Date</p>
                  <div className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-gray-500" />
                    <p className="font-medium text-gray-900">{formatDate(certificate.issued_on || certificate.issue_date)}</p>
                  </div>
                </div>
              </div>

              {certificate.expiry_date && (
                <div>
                  <p className="text-sm text-gray-600">Expiry Date</p>
                  <div className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-gray-500" />
                    <p className="font-medium text-gray-900">{formatDate(certificate.expiry_date)}</p>
                  </div>
                </div>
              )}

              {certificate.credential_id && (
                <div>
                  <p className="text-sm text-gray-600">Credential ID</p>
                  <p className="font-medium text-gray-900">{certificate.credential_id}</p>
                </div>
              )}

              {(certificate.certificate_url || certificate.document_url) && (
                <div>
                  <p className="text-sm text-gray-600 mb-2">Certificate Document</p>
                  <a
                    href={certificate.certificate_url || certificate.document_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-3 py-2 bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 transition-colors"
                  >
                    <LinkIcon className="h-4 w-4" />
                    View Certificate
                  </a>
                </div>
              )}
              
              {certificate.description && (
                <div>
                  <p className="text-sm text-gray-600">Description</p>
                  <p className="text-gray-900 mt-1 leading-relaxed">{certificate.description}</p>
                </div>
              )}
            </div>
          </div>

          {/* Gallery Publication Section (TSD-1) */}
          {certificate.gallery_cover_image || certificate.gallery_description || (certificate.gallery_images && certificate.gallery_images.length > 0) ? (
            <div className="bg-purple-50 border border-purple-100 rounded-xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <Globe className="h-5 w-5 text-purple-600" />
                <h4 className="font-semibold text-purple-900">Gallery Publication</h4>
                {certificate.gallery_status && (
                  <span className={`ml-auto inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    certificate.gallery_status === 'approved'
                      ? 'bg-purple-100 text-purple-800'
                      : certificate.gallery_status === 'pending'
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-gray-100 text-gray-700'
                  }`}>
                    {certificate.gallery_status === 'approved' ? (
                      <>
                        <Check className="h-3.5 w-3.5" /> Gallery Approved
                      </>
                    ) : certificate.gallery_status === 'pending' ? (
                      <>
                        <Upload className="h-3.5 w-3.5" /> Gallery Pending
                      </>
                    ) : certificate.gallery_status === 'published' ? (
                      <>
                        <Eye className="h-3.5 w-3.5" /> Gallery Published
                      </>
                    ) : (
                      certificate.gallery_status
                    )}
                  </span>
                )}
              </div>

              {/* Cover Image */}
              {certificate.gallery_cover_image && (() => {
                const coverUrl = certificate.gallery_cover_image;
                const safeFallbackCover = toSafeHttpUrl(coverUrl);
                const resolvedCover =
                  resolvedUrls[coverUrl] ||
                  (!isStorageMediaUrl(coverUrl) || failedUrls[coverUrl] ? safeFallbackCover : null);
                if (!resolvedCover && !isStorageMediaUrl(coverUrl)) return null;
                return (
                  <div className="mb-4">
                    <p className="text-xs font-medium text-purple-700 mb-2 flex items-center gap-1">
                      <Image className="h-3 w-3" /> Cover Image
                    </p>
                    {resolvedCover ? (
                      <img
                        src={resolvedCover}
                        alt="Gallery cover"
                        className="w-full max-h-48 object-cover rounded-lg border border-purple-200"
                      />
                    ) : (
                      <div className="w-full h-48 bg-gray-100 animate-pulse rounded-lg border border-purple-200" />
                    )}
                  </div>
                );
              })()}

              {/* Gallery Description */}
              {certificate.gallery_description && (
                <div className="mb-4">
                  <p className="text-xs font-medium text-purple-700 mb-1">Gallery Description</p>
                  <p className="text-sm text-gray-700 leading-relaxed">{certificate.gallery_description}</p>
                </div>
              )}

              {/* Gallery Images */}
              {certificate.gallery_images && certificate.gallery_images.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-purple-700 mb-2 flex items-center gap-1">
                    <Image className="h-3 w-3" /> Screenshots ({certificate.gallery_images.length})
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {certificate.gallery_images.map((url: string, idx: number) => {
                      const safeUrl = toSafeHttpUrl(url);
                      const resolvedShot =
                        resolvedUrls[url] ||
                        (!isStorageMediaUrl(url) || failedUrls[url] ? safeUrl : null);
                      const safeHref = resolvedUrls[url] || safeUrl;
                      if (!safeHref && !isStorageMediaUrl(url)) {
                        return (
                          <span key={idx} className="text-xs text-gray-500">
                            Invalid screenshot URL
                          </span>
                        );
                      }
                      return (
                        <a
                          key={idx}
                          href={safeHref || '#'}
                          onClick={(e) => {
                            e.preventDefault();
                            if (!safeHref) return;
                            openFile(url, `screenshot-${idx + 1}`, (msg) => toast.error(msg));
                          }}
                        >
                          {resolvedShot ? (
                            <img
                              src={resolvedShot}
                              alt={`Screenshot ${idx + 1}`}
                              className="w-full h-20 object-cover rounded-lg border border-purple-200 hover:opacity-80 transition-opacity"
                            />
                          ) : (
                            <div className="w-full h-20 bg-gray-100 animate-pulse rounded-lg border border-purple-200" />
                          )}
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* Submission Details */}
          <div className="bg-yellow-50 rounded-xl p-4">
            <h3 className="text-lg font-semibold text-gray-900 mb-3">Submission Details</h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Status</p>
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusBadge(certificate.approval_status).className}`}>
                  {getStatusBadge(certificate.approval_status).label}
                </span>
              </div>
              <div>
                <p className="text-sm text-gray-600">Submitted On</p>
                <p className="font-medium text-gray-900">{formatDate(certificate.created_at)}</p>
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
                placeholder="Please provide a reason for rejecting this certificate..."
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
              This certificate has already been {certificate.approval_status}. No further action is available.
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
                Approve Certificate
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

export default CertificateDetailsModal;
