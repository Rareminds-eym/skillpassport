import React, { useEffect, useState } from 'react';
import { 
  X, 
  CheckCircle, 
  XCircle, 
  Calendar, 
  Building, 
  User, 
  Clock,
  ExternalLink,
  Github,
  FileText,
  Video,
  Presentation,
  Code,
  Image,
  Globe,
  Upload,
  Eye,
  Check,
} from 'lucide-react';
import { getDocumentUrl } from '@/shared/api/fileUploadService';
import { ssoClient } from '@/shared/api/ssoClient';
import { approveProject, rejectProject } from '@/shared/api/verificationService';
import { openFile } from '@/shared/lib/openFile';
import { toast } from 'react-hot-toast';
import type { ProjectDetailsModalProps } from '../model/types';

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

const ProjectDetailsModal: React.FC<ProjectDetailsModalProps> = ({ 
  project, 
  isOpen, 
  onClose, 
  onAction, 
  currentUserId 
}) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [notes, setNotes] = useState('');
  const [showNotesInput, setShowNotesInput] = useState(false);
  const [actionType, setActionType] = useState<'approve' | 'reject' | ''>('');
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const imagesKey = JSON.stringify(project?.gallery_images);

  useEffect(() => {
    if (!isOpen || !project) {
      setResolvedUrls({});
      setFailedUrls({});
      return;
    }

    const candidates = [
      project.gallery_cover_image,
      ...(Array.isArray(project.gallery_images) ? project.gallery_images : []),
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
  }, [isOpen, project?.id, project?.gallery_cover_image, imagesKey]);

  if (!isOpen || !project) return null;

  const isPending = (project.approval_status || 'pending').toLowerCase() === 'pending';

  const getStatusBadge = (status?: string): { label: string; className: string } => {
    const normalized = (status || 'pending').toLowerCase();
    if (normalized === 'approved') return { label: 'Approved', className: 'bg-green-100 text-green-800' };
    if (normalized === 'rejected') return { label: 'Rejected', className: 'bg-red-100 text-red-800' };
    return { label: 'Pending Approval', className: 'bg-yellow-100 text-yellow-800' };
  };

  const getApprovalAuthority = (): 'college_admin' | 'school_admin' => {
    const authority = project?.approval_authority;
    if (authority === 'college_admin' || authority === 'school_admin') {
      return authority;
    }
    return 'school_admin';
  };

  const handleApprove = async () => {
    if (!currentUserId) {
      toast.error('User not authenticated');
      return;
    }

    const projectId = project.id || project.project_id;
    if (!projectId) {
      toast.error('Invalid project ID');
      return;
    }

    setIsProcessing(true);
    try {
      const approvalAuthority = getApprovalAuthority();
      await approveProject(
        projectId,
        currentUserId,
        notes,
        approvalAuthority
      );
      
      toast.success('Project approved successfully!');
      
      // Call onAction and wait for parent to refresh data before closing modal
      if (onAction) {
        try {
          const result = onAction('approved', project);
          if (result instanceof Promise) {
            await result;
          }
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }
      
      onClose();
    } catch (error) {
      console.error('Error approving project:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to approve project');
    } finally {
      setIsProcessing(false);
      setNotes('');
      setShowNotesInput(false);
    }
  };

  const handleReject = async () => {
    if (!notes.trim()) {
      toast.error('Please provide a reason for rejection');
      return;
    }

    if (!currentUserId) {
      toast.error('User not authenticated');
      return;
    }

    const projectId = project.id || project.project_id;
    if (!projectId) {
      toast.error('Invalid project ID');
      return;
    }

    setIsProcessing(true);
    try {
      const approvalAuthority = getApprovalAuthority();
      await rejectProject(
        projectId,
        currentUserId,
        notes,
        approvalAuthority
      );
      
      toast.success('Project rejected successfully!');
      
      // Call onAction and wait for parent to refresh data before closing modal
      if (onAction) {
        try {
          const result = onAction('rejected', project);
          if (result instanceof Promise) {
            await result;
          }
        } catch (callbackError) {
          console.warn('onAction callback failed:', callbackError);
        }
      }
      
      onClose();
    } catch (error) {
      console.error('Error rejecting project:', error);
      toast.error((error instanceof Error ? error.message : String(error)) || 'Failed to reject project');
    } finally {
      setIsProcessing(false);
      setNotes('');
      setShowNotesInput(false);
    }
  };

  const handleActionClick = (type: 'approve' | 'reject') => {
    setActionType(type);
    setShowNotesInput(true);
  };

  const formatDate = (dateString: string | null | undefined): string => {
    if (!dateString) return 'Not specified';
    return new Date(dateString).toLocaleDateString();
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <Building className="h-6 w-6 text-blue-600" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-gray-900">Project Review</h2>
              <p className="text-sm text-gray-600">Submitted by {project.learner_name}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="h-5 w-5 text-gray-500" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6">
          {/* Project Info */}
          <div className="bg-gray-50 rounded-xl p-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">{project.title}</h3>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
              <div className="flex items-center gap-2 text-sm">
                <User className="h-4 w-4 text-gray-500" />
                <span className="text-gray-600">Learner:</span>
                <span className="font-medium">{project.learner_name}</span>
              </div>
              
              {project.organization && (
                <div className="flex items-center gap-2 text-sm">
                  <Building className="h-4 w-4 text-gray-500" />
                  <span className="text-gray-600">Organization:</span>
                  <span className="font-medium">{project.organization}</span>
                </div>
              )}
              
              {project.status && (
                <div className="flex items-center gap-2 text-sm">
                  <Clock className="h-4 w-4 text-gray-500" />
                  <span className="text-gray-600">Status:</span>
                  <span className="font-medium">{project.status}</span>
                </div>
              )}
              
              <div className="flex items-center gap-2 text-sm">
                <Calendar className="h-4 w-4 text-gray-500" />
                <span className="text-gray-600">Duration:</span>
                <span className="font-medium">
                  {formatDate(project.start_date)} - {formatDate(project.end_date)}
                </span>
              </div>
            </div>

            {project.description && (
              <div className="mb-4">
                <h4 className="font-medium text-gray-900 mb-2">Description</h4>
                <p className="text-gray-700 text-sm leading-relaxed">{project.description}</p>
              </div>
            )}

            {/* Tech Stack */}
            {project.tech_stack && project.tech_stack.length > 0 && (
              <div className="mb-4">
                <h4 className="font-medium text-gray-900 mb-2">Technologies Used</h4>
                <div className="flex flex-wrap gap-2">
                  {project.tech_stack.map((tech, index) => (
                    <span 
                      key={index}
                      className="px-3 py-1 bg-blue-100 text-blue-700 text-sm rounded-full flex items-center gap-1"
                    >
                      <Code className="h-3 w-3" />
                      {tech}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Project Links */}
            <div className="flex flex-wrap gap-3">
              {project.demo_link && (
                <a
                  href={project.demo_link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 bg-green-100 text-green-700 rounded-lg hover:bg-green-200 transition-colors text-sm"
                >
                  <ExternalLink className="h-4 w-4" />
                  Live Demo
                </a>
              )}
              
              {project.github_link && (
                <a
                  href={project.github_link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm"
                >
                  <Github className="h-4 w-4" />
                  Source Code
                </a>
              )}
              
              {project.certificate_url && (
                <a
                  href={project.certificate_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 transition-colors text-sm"
                >
                  <FileText className="h-4 w-4" />
                  Certificate
                </a>
              )}
              
              {project.video_url && (
                <a
                  href={project.video_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 bg-red-100 text-red-700 rounded-lg hover:bg-red-200 transition-colors text-sm"
                >
                  <Video className="h-4 w-4" />
                  Video Demo
                </a>
              )}
              
              {project.ppt_url && (
                <a
                  href={project.ppt_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200 transition-colors text-sm"
                >
                  <Presentation className="h-4 w-4" />
                  Presentation
                </a>
              )}
            </div>
          </div>

          {/* Gallery Publication Section (TSD-1) */}
          {project.gallery_cover_image || project.gallery_description || (project.gallery_images && project.gallery_images.length > 0) || project.gallery_video_url ? (
            <div className="bg-purple-50 border border-purple-100 rounded-xl p-5">
              <div className="flex items-center gap-2 mb-4">
                <Globe className="h-5 w-5 text-purple-600" />
                <h4 className="font-semibold text-purple-900">Gallery Publication</h4>
                {project.gallery_status && (
                  <span className={`ml-auto inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    project.gallery_status === 'approved'
                      ? 'bg-purple-100 text-purple-800'
                      : project.gallery_status === 'pending'
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-gray-100 text-gray-700'
                  }`}>
                    {project.gallery_status === 'approved' ? (
                      <>
                        <Check className="h-3.5 w-3.5" /> Gallery Approved
                      </>
                    ) : project.gallery_status === 'pending' ? (
                      <>
                        <Upload className="h-3.5 w-3.5" /> Gallery Pending
                      </>
                    ) : project.gallery_status === 'published' ? (
                      <>
                        <Eye className="h-3.5 w-3.5" /> Gallery Published
                      </>
                    ) : (
                      project.gallery_status
                    )}
                  </span>
                )}
              </div>

              {/* Cover Image */}
              {project.gallery_cover_image && (() => {
                const coverUrl = project.gallery_cover_image;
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
              {project.gallery_description && (
                <div className="mb-4">
                  <p className="text-xs font-medium text-purple-700 mb-1">Gallery Description</p>
                  <p className="text-sm text-gray-700 leading-relaxed">{project.gallery_description}</p>
                </div>
              )}

              {/* Gallery Images */}
              {project.gallery_images && project.gallery_images.length > 0 && (
                <div className="mb-4">
                  <p className="text-xs font-medium text-purple-700 mb-2 flex items-center gap-1">
                    <Image className="h-3 w-3" /> Screenshots ({project.gallery_images.length})
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {project.gallery_images.map((url: string, idx: number) => {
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

              {/* Gallery Video */}
              {project.gallery_video_url && (() => {
                const safeVideoUrl = toSafeHttpUrl(project.gallery_video_url);
                if (!safeVideoUrl) {
                  return (
                    <span className="text-xs text-gray-500">
                      Invalid demo video URL
                    </span>
                  );
                }
                return (
                  <div>
                    <a
                      href={safeVideoUrl}
                      onClick={(e) => {
                        e.preventDefault();
                        openFile(safeVideoUrl, 'project-demo-video', (msg) => toast.error(msg));
                      }}
                      className="flex items-center gap-2 px-4 py-2 bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200 transition-colors text-sm w-fit"
                    >
                      <Video className="h-4 w-4" />
                      Watch Demo Video
                    </a>
                  </div>
                );
              })()}
            </div>
          ) : null}

          {/* Submission Details */}
          <div className="bg-yellow-50 rounded-xl p-4">
            <h4 className="font-medium text-gray-900 mb-3">Submission Details</h4>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Status</p>
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusBadge(project.approval_status).className}`}>
                  {getStatusBadge(project.approval_status).label}
                </span>
              </div>
              <div>
                <p className="text-sm text-gray-600">Submitted On</p>
                <p className="font-medium text-gray-900">{formatDate(project.created_at)}</p>
              </div>
            </div>
          </div>

          {/* Notes Input */}
          {showNotesInput && (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-4">
              <h4 className="font-medium text-gray-900 mb-2">
                {actionType === 'approve' ? 'Approval Notes (Optional)' : 'Rejection Reason (Required)'}
              </h4>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={
                  actionType === 'approve' 
                    ? 'Add any notes about the approval...' 
                    : 'Please provide a reason for rejection...'
                }
                className="w-full p-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                rows={3}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-gray-200 bg-gray-50 rounded-b-2xl">
          {!isPending && (
            <p className="px-6 pt-4 text-sm text-gray-500">
              This project has already been {project.approval_status}. No further action is available.
            </p>
          )}
          <div className="flex items-center justify-between p-6">
          <div className="text-sm text-gray-600">
            Submitted on {formatDate(project.created_at)}
          </div>

          <div className="flex items-center gap-3">
            {!showNotesInput ? (
              <>
                <button
                  onClick={() => handleActionClick('reject')}
                  className="flex items-center gap-2 px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-50"
                  disabled={isProcessing || !isPending}
                >
                  <XCircle className="h-4 w-4" />
                  Reject
                </button>

                <button
                  onClick={() => handleActionClick('approve')}
                  className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white hover:bg-green-700 rounded-lg transition-colors disabled:opacity-50"
                  disabled={isProcessing || !isPending}
                >
                  <CheckCircle className="h-4 w-4" />
                  Approve
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    setShowNotesInput(false);
                    setNotes('');
                    setActionType('');
                  }}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
                  disabled={isProcessing}
                >
                  Cancel
                </button>
                
                <button
                  onClick={actionType === 'approve' ? handleApprove : handleReject}
                  disabled={isProcessing || (actionType === 'reject' && !notes.trim())}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-colors ${
                    actionType === 'approve'
                      ? 'bg-green-600 text-white hover:bg-green-700 disabled:bg-green-400'
                      : 'bg-red-600 text-white hover:bg-red-700 disabled:bg-red-400'
                  }`}
                >
                  {isProcessing ? (
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                  ) : actionType === 'approve' ? (
                    <CheckCircle className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  {actionType === 'approve' ? 'Confirm Approval' : 'Confirm Rejection'}
                </button>
              </>
            )}
          </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProjectDetailsModal;