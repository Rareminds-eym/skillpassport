import React, { useState, useEffect, useRef } from 'react';
import {
  DocumentIcon,
  EyeIcon,
  ArrowDownTrayIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  ArrowUpTrayIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  getlearnerDocuments,
  getlearnerDocumentUrl,
  uploadlearnerDocument,
  deletelearnerDocument,
  validatelearnerDocument,
  type LearnerDocument,
} from '@/features/learner-profile/api';
import { ssoClient } from '@/shared/api/ssoClient';
import { openFile } from '@/shared/lib/openFile';

interface DocumentsTabProps {
  learner: any;
  loading?: boolean;
  canManage?: boolean;
}

const ACCEPTED_FILE_EXTENSIONS =
  '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.jpg,.jpeg,.png,.gif,.webp';

const DOCUMENT_TYPE_OPTIONS: Array<{ value: LearnerDocument['type']; label: string }> = [
  { value: 'resume', label: 'Resume / CV' },
  { value: 'certificate', label: 'Certificate' },
  { value: 'transcript', label: 'Transcript' },
  { value: 'id_proof', label: 'ID Proof' },
  { value: 'multimedia', label: 'Images' },
  { value: 'other', label: 'Other Document' },
];

type PreviewKind = 'image' | 'pdf' | 'download';

function getFileKindInfo(doc: LearnerDocument): { label: string; previewKind: PreviewKind } {
  const ext = doc.name.split('.').pop()?.toLowerCase() || '';
  const mime = (doc.mimeType || '').toLowerCase();

  if (mime.startsWith('image/') && !mime.includes('svg')) {
    return { label: `Image (${ext.toUpperCase() || 'IMG'})`, previewKind: 'image' };
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return { label: 'PDF Document', previewKind: 'pdf' };
  }
  if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) {
    return { label: `Image (${ext.toUpperCase()})`, previewKind: 'image' };
  }
  if (['doc', 'docx'].includes(ext)) return { label: 'Word Document', previewKind: 'download' };
  if (['xls', 'xlsx', 'csv'].includes(ext)) return { label: 'Spreadsheet', previewKind: 'download' };
  if (['ppt', 'pptx'].includes(ext)) return { label: 'Presentation', previewKind: 'download' };
  if (ext === 'txt') return { label: 'Text Document', previewKind: 'download' };
  return { label: ext ? `${ext.toUpperCase()} File` : 'Document', previewKind: 'download' };
}

const DocumentsTab: React.FC<DocumentsTabProps> = ({ learner, loading: externalLoading = false, canManage = false }) => {
  const [documents, setDocuments] = useState<LearnerDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadSuccess, setDownloadSuccess] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<LearnerDocument['type']>('multimedia');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [deletingUrl, setDeletingUrl] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    doc: LearnerDocument;
    src: string;
    kind: Exclude<PreviewKind, 'download'>;
    isBlob: boolean;
  } | null>(null);
  const [loadingPreviewUrl, setLoadingPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (learner?.id) {
      loadDocuments();
    }
  }, [learner?.id]);

  useEffect(() => {
    return () => {
      if (previewDoc?.isBlob) {
        URL.revokeObjectURL(previewDoc.src);
      }
    };
  }, [previewDoc]);

  useEffect(() => {
    if (uploadSuccess) {
      const timer = setTimeout(() => setUploadSuccess(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [uploadSuccess]);

  // Clear download success message after 3 seconds
  useEffect(() => {
    if (downloadSuccess) {
      const timer = setTimeout(() => {
        setDownloadSuccess(null);
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [downloadSuccess]);

  // Clear download error message after 5 seconds
  useEffect(() => {
    if (downloadError) {
      const timer = setTimeout(() => {
        setDownloadError(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [downloadError]);

  const loadDocuments = async () => {
    try {
      setLoading(true);
      setError(null);
      const docs = await getlearnerDocuments(learner.id);
      setDocuments(docs);
    } catch (err) {
      setError('Failed to load documents');
    } finally {
      setLoading(false);
    }
  };

  const closePreview = () => {
    setPreviewDoc((prev) => {
      if (prev?.isBlob) URL.revokeObjectURL(prev.src);
      return null;
    });
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !learner?.id) return;

    setUploadError(null);
    setUploadSuccess(null);

    const validation = validatelearnerDocument(file, selectedType);
    if (!validation.valid) {
      setUploadError(validation.error || 'Invalid file');
      return;
    }

    try {
      setUploading(true);
      const result = await uploadlearnerDocument(learner.id, file, selectedType);
      if (!result.success) {
        setUploadError(result.error || 'Failed to upload document');
        return;
      }
      setUploadSuccess(`${file.name} uploaded`);
      await loadDocuments();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload document');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDocument = async (doc: LearnerDocument) => {
    if (!learner?.id) return;
    try {
      setDeletingUrl(doc.url);
      setUploadError(null);
      const ok = await deletelearnerDocument(learner.id, doc.url);
      if (!ok) {
        setUploadError(`Failed to delete ${doc.name}`);
        return;
      }
      if (previewDoc?.doc.url === doc.url) {
        closePreview();
      }
      await loadDocuments();
    } finally {
      setDeletingUrl(null);
    }
  };

  const handleViewDocument = async (document: LearnerDocument) => {
    const { previewKind } = getFileKindInfo(document);
    if (previewKind === 'download') {
      await handleDownloadDocument(document);
      return;
    }

    try {
      setLoadingPreviewUrl(document.url);
      setDownloadError(null);
      const proxyUrl = getlearnerDocumentUrl(document.url, 'inline');
      const response = await ssoClient.fetch(proxyUrl);
      if (!response.ok) {
        throw new Error(`Failed to load file (${response.status})`);
      }

      const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
      // Only allow safe MIME types: PDFs and images. Everything else downloads.
      const isAllowedType = contentType.includes('application/pdf') || 
                            contentType.startsWith('image/');
      if (!isAllowedType) {
        await openFile(document.url, document.name, (msg) => setDownloadError(msg));
        return;
      }

      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      setPreviewDoc((prev) => {
        if (prev?.isBlob) URL.revokeObjectURL(prev.src);
        return { doc: document, src: blobUrl, kind: previewKind, isBlob: true };
      });
    } catch {
      setDownloadError(document.url);
    } finally {
      setLoadingPreviewUrl(null);
    }
  };

  const handleDownloadDocument = async (document: LearnerDocument) => {
    try {
      setDownloading(document.url);
      setDownloadError(null);
      setDownloadSuccess(null);

      let failed = false;
      await openFile(document.url, document.name, () => {
        failed = true;
        setDownloadError(document.url);
      });
      if (!failed) {
        setDownloadSuccess(document.url);
      }
    } finally {
      setDownloading(null);
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatDate = (dateString: string): string => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  const getDocumentTypeConfig = (type: string) => {
    const typeConfig = {
      resume: { 
        icon: '📄', 
        label: 'Resume/CV', 
        color: 'text-blue-600',
        bgColor: 'bg-blue-50',
        borderColor: 'border-blue-200'
      },
      certificate: { 
        icon: '🏆', 
        label: 'Certificate', 
        color: 'text-yellow-600',
        bgColor: 'bg-yellow-50',
        borderColor: 'border-yellow-200'
      },
      transcript: { 
        icon: '📊', 
        label: 'Transcript', 
        color: 'text-green-600',
        bgColor: 'bg-green-50',
        borderColor: 'border-green-200'
      },
      id_proof: { 
        icon: '🆔', 
        label: 'ID Proof', 
        color: 'text-purple-600',
        bgColor: 'bg-purple-50',
        borderColor: 'border-purple-200'
      },
      multimedia: {
        icon: '🖼️',
        label: 'Images',
        color: 'text-indigo-600',
        bgColor: 'bg-indigo-50',
        borderColor: 'border-indigo-200'
      },
      other: {
        icon: '📎',
        label: 'Other Documents',
        color: 'text-gray-600',
        bgColor: 'bg-gray-50',
        borderColor: 'border-gray-200'
      }
    };
    return (typeConfig as Record<string, typeof typeConfig.other>)[type] || typeConfig.other;
  };

  const groupDocumentsByType = (docs: LearnerDocument[]) => {
    const grouped = docs.reduce((acc, doc) => {
      const type = doc.type || 'other';
      if (!acc[type]) {
        acc[type] = [];
      }
      acc[type].push(doc);
      return acc;
    }, {} as Record<string, LearnerDocument[]>);
    
    return grouped;
  };

  const renderUploadPanel = () => {
    if (!canManage) return null;
    return (
      <div className="mb-6 bg-gray-50 border border-gray-200 rounded-lg p-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1">
            <label htmlFor="learner-doc-type" className="block text-xs font-medium text-gray-700 mb-1">
              Category
            </label>
            <select
              id="learner-doc-type"
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value as LearnerDocument['type'])}
              disabled={uploading}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none"
            >
              {DOCUMENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:pt-5">
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_FILE_EXTENSIONS}
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-50"
            >
              <ArrowUpTrayIcon className="h-4 w-4 mr-2" />
              {uploading ? 'Uploading...' : 'Upload Document'}
            </button>
          </div>
        </div>
        <p className="mt-2 text-xs text-gray-500">
          Supports PDF, Word, Excel, PowerPoint, Text/CSV, and Images (JPG, PNG, GIF, WebP) up to 10 MB.
        </p>
        {uploadError && (
          <p className="mt-2 text-xs text-red-600">{uploadError}</p>
        )}
        {uploadSuccess && (
          <p className="mt-2 text-xs text-green-600">{uploadSuccess}</p>
        )}
      </div>
    );
  };

  if (loading || externalLoading) {
    return (
      <div className="p-6">
        <div className="flex items-center justify-center py-20">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-600"></div>
          <span className="ml-2 text-gray-600">Loading documents...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6">
        <div className="text-center py-20">
          <DocumentIcon className="mx-auto h-12 w-12 text-gray-400" />
          <h3 className="mt-2 text-sm font-medium text-gray-900">Error loading documents</h3>
          <p className="mt-1 text-sm text-gray-500">{error}</p>
          <button
            onClick={loadDocuments}
            className="mt-4 inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-primary-700 bg-primary-100 hover:bg-primary-200"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (documents.length === 0) {
    return (
      <div className="p-6">
        {renderUploadPanel()}
        <div className="text-center py-12">
          <DocumentIcon className="mx-auto h-12 w-12 text-gray-400" />
          <h3 className="mt-2 text-sm font-medium text-gray-900">No documents found</h3>
        <p className="text-sm text-gray-500">
          {canManage ? 'Upload documents or images for this learner above.' : "This learner hasn't uploaded any documents yet."}
        </p>
        </div>
      </div>
    );
  }

  const groupedDocuments = groupDocumentsByType(documents);

  return (
    <div className="p-6">
      <div className="mb-4">
        <h3 className="text-lg font-medium text-gray-900 mb-1">Learner Documents</h3>
        <p className="text-sm text-gray-500">View and download documents and images uploaded for the learner</p>
      </div>

      {renderUploadPanel()}

      <div className="space-y-6">
        {Object.entries(groupedDocuments).map(([type, docs]) => {
          const typeConfig = getDocumentTypeConfig(type);
          return (
            <div key={type} className="bg-white border border-gray-200 rounded-lg overflow-hidden">
              <div className={`px-4 py-3 ${typeConfig.bgColor} border-b ${typeConfig.borderColor}`}>
                <h4 className={`text-sm font-medium ${typeConfig.color} flex items-center`}>
                  <span className="mr-2">{typeConfig.icon}</span>
                  {typeConfig.label}
                </h4>
              </div>
              
              <div className="divide-y divide-gray-200">
                {docs.map((doc, index) => {
                  const fileKind = getFileKindInfo(doc);
                  return (
                  <div key={doc.url || index} className="p-4 hover:bg-gray-50 transition-colors">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center space-x-3 flex-1 min-w-0">
                        <div className="flex-shrink-0">
                          <DocumentIcon className={`h-6 w-6 ${typeConfig.color}`} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {doc.name}
                          </p>
                          <p className="text-xs text-gray-500 mt-1">
                            {fileKind.label} • {formatFileSize(doc.size)} • Uploaded {formatDate(doc.uploadedAt)}
                          </p>
                        </div>
                      </div>
                      
                      <div className="flex items-center space-x-2 ml-4">
                        <button
                          onClick={() => handleViewDocument(doc)}
                          disabled={loadingPreviewUrl === doc.url}
                          className="inline-flex items-center px-3 py-1.5 border border-blue-300 text-xs font-medium rounded text-blue-700 bg-blue-50 hover:bg-blue-100 transition-colors disabled:opacity-50"
                          title={fileKind.previewKind === 'download' ? 'Download document' : 'Preview'}
                        >
                          <EyeIcon className="h-3 w-3 mr-1" />
                          {loadingPreviewUrl === doc.url ? 'Opening...' : 'View'}
                        </button>
                        
                        <button
                          onClick={() => handleDownloadDocument(doc)}
                          disabled={downloading === doc.url}
                          className={`inline-flex items-center px-3 py-1.5 border text-xs font-medium rounded transition-colors ${
                            downloading === doc.url
                              ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                              : downloadSuccess === doc.url
                              ? 'border-green-300 bg-green-50 text-green-700 hover:bg-green-100'
                              : 'border-gray-300 text-gray-700 bg-white hover:bg-gray-50'
                          }`}
                          title="Download document"
                        >
                          {downloading === doc.url ? (
                            <>
                              <div className="animate-spin h-3 w-3 border border-gray-300 border-t-gray-600 rounded-full mr-1" />
                              Downloading...
                            </>
                          ) : downloadSuccess === doc.url ? (
                            <>
                              <CheckCircleIcon className="h-3 w-3 mr-1" />
                              Downloaded
                            </>
                          ) : (
                            <>
                              <ArrowDownTrayIcon className="h-3 w-3 mr-1" />
                              Download
                            </>
                          )}
                        </button>

                        {canManage && (
                          <button
                            onClick={() => handleDeleteDocument(doc)}
                            disabled={deletingUrl === doc.url}
                            className="inline-flex items-center px-2.5 py-1.5 border border-red-200 text-xs font-medium rounded text-red-600 bg-red-50 hover:bg-red-100 transition-colors disabled:opacity-50"
                            title="Delete document"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {previewDoc && (
        <div className="fixed inset-0 z-50 bg-black bg-opacity-60 flex items-center justify-center p-4" onClick={closePreview}>
          <div className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
              <p className="text-sm font-medium text-gray-900 truncate">{previewDoc.doc.name}</p>
              <button
                type="button"
                onClick={closePreview}
                className="p-1 text-gray-400 hover:text-gray-600 rounded"
                aria-label="Close preview"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
            <div className="p-4 flex-1 overflow-auto flex items-center justify-center bg-gray-100">
              {previewDoc.kind === 'image' && (
                <img src={previewDoc.src} alt={previewDoc.doc.name} className="max-h-[75vh] max-w-full object-contain rounded" />
              )}
              {previewDoc.kind === 'pdf' && (
                <iframe src={previewDoc.src} title={previewDoc.doc.name} className="w-full h-[75vh] rounded border border-gray-200 bg-white" />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      {downloadSuccess && (
        <div className="fixed bottom-4 right-4 bg-green-50 border border-green-200 rounded-lg p-4 shadow-lg flex items-center space-x-3 z-50">
          <CheckCircleIcon className="h-5 w-5 text-green-600" />
          <div>
            <p className="text-sm font-medium text-green-900">Download started</p>
            <p className="text-xs text-green-700">Check your downloads folder</p>
          </div>
        </div>
      )}

      {downloadError && (
        <div className="fixed bottom-4 right-4 bg-red-50 border border-red-200 rounded-lg p-4 shadow-lg flex items-center space-x-3 z-50">
          <ExclamationCircleIcon className="h-5 w-5 text-red-600" />
          <div>
            <p className="text-sm font-medium text-red-900">Failed to load file</p>
            <p className="text-xs text-red-700">Please try again</p>
          </div>
        </div>
      )}
    </div>
  );
};

export default DocumentsTab;