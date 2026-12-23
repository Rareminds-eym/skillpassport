import toast from 'react-hot-toast';
import { getLogger } from '@/shared/config/logging';
import {
  Briefcase,
  Image,
  Loader2,
  Plus,
  Save,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteFile, getDocumentUrl } from '@/shared/api/fileUploadService';
import { ssoClient } from '@/shared/api/ssoClient';
import { Button } from '@/shared/ui/ButtonNew';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/DialogNew';
import { Input } from '@/shared/ui/Input';
import { Label } from '@/shared/ui/Label';
import { Progress } from '@/shared/ui/Progress';
import { Textarea } from '@/shared/ui/Textarea';
import { FIELD_CONFIGS } from "./fieldConfigs";
import { calculateDuration, calculateProgress, generateUuid, isValidUrl, parsePositiveNumber, parseSkills } from "./utils";

const logger = getLogger('ProfileItemModal');

const isStorageMediaUrl = (url) => {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('blob:') || url.startsWith('data:')) return false;
  if (url.includes('/api/storage/document-access')) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return (
      parsed.hostname === window.location.hostname ||
      parsed.hostname === 'storage-sp.rareminds.in' ||
      parsed.hostname.endsWith('.r2.dev')
    );
  } catch {
    return !url.includes('://');
  }
};

const fetchGalleryBlobUrl = async (url, { timeoutMs = 15000 } = {}) => {
  const proxyUrl = url.includes('/api/storage/document-access')
    ? url
    : getDocumentUrl(url, 'inline');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await ssoClient.fetch(proxyUrl, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  } finally {
    clearTimeout(timer);
  }
};

const ProfileItemModal = ({
  isOpen,
  onClose,
  type,
  item = null, // null for add, object for edit
  onSave
}) => {
  const config = FIELD_CONFIGS[type];

  const [formData, setFormData] = useState(() => {
    const defaults = config?.getDefaultValues?.() || {};
    // Ensure skillsList is always an array for skills_manager fields
    if (!defaults.skillsList) {
      defaults.skillsList = [];
    }
    return defaults;
  });
  const [isSaving, setIsSaving] = useState(false);
  const [resolvedGalleryUrls, setResolvedGalleryUrls] = useState({});
  const [failedGalleryUrls, setFailedGalleryUrls] = useState({});
  const [loadingVideoPreview, setLoadingVideoPreview] = useState(false);
  const [previewMedia, setPreviewMedia] = useState(null);
  const localBlobUrlsRef = useRef(new Set());
  const uploadedSessionUrlsRef = useRef(new Set());
  const resolvedCacheRef = useRef(new Map());
  const inFlightFetchesRef = useRef(new Set());
  const failedCacheRef = useRef(new Set());
  const savedSessionRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const formDataRef = useRef(formData);
  formDataRef.current = formData;

  const createTrackedBlobUrl = useCallback((file) => {
    const blobUrl = URL.createObjectURL(file);
    localBlobUrlsRef.current.add(blobUrl);
    return blobUrl;
  }, []);

  const revokeTrackedBlobUrl = useCallback((blobUrl) => {
    if (!blobUrl || typeof blobUrl !== 'string') return;
    if (localBlobUrlsRef.current.has(blobUrl)) {
      URL.revokeObjectURL(blobUrl);
      localBlobUrlsRef.current.delete(blobUrl);
    } else if (blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(blobUrl);
    }
  }, []);

  const deleteSessionUpload = useCallback((url) => {
    if (!url || !uploadedSessionUrlsRef.current.has(url)) return;
    uploadedSessionUrlsRef.current.delete(url);
    deleteFile(url).catch((err) => {
      logger.warn('Failed to cleanup orphaned R2 upload', { url, error: err?.message });
    });
  }, []);

  const cleanupSessionResources = useCallback((deleteUncommittedR2) => {
    localBlobUrlsRef.current.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
    localBlobUrlsRef.current.clear();

    resolvedCacheRef.current.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
    resolvedCacheRef.current.clear();
    inFlightFetchesRef.current.clear();
    failedCacheRef.current.clear();

    if (deleteUncommittedR2) {
      const pendingDeletes = Array.from(uploadedSessionUrlsRef.current);
      uploadedSessionUrlsRef.current.clear();
      pendingDeletes.forEach((url) => {
        deleteFile(url).catch((err) => {
          logger.warn('Failed to cleanup cancelled R2 upload', { url, error: err?.message });
        });
      });
    } else {
      uploadedSessionUrlsRef.current.clear();
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      savedSessionRef.current = false;
      return;
    }
    cleanupSessionResources(!savedSessionRef.current);
  }, [isOpen, cleanupSessionResources]);

  useEffect(() => {
    return () => {
      cleanupSessionResources(!savedSessionRef.current);
    };
  }, [cleanupSessionResources]);

  useEffect(() => {
    if (item) {
      // Edit mode - populate form with existing data
      const editData = { ...config.getDefaultValues() };

      // VERSIONING FIX: If item has pending edit data, use that for editing
      const sourceData = item._hasPendingEdit && item.pending_edit_data ? item : item;

      // Copy all fields from the item, including id
      Object.keys(sourceData).forEach(key => {
        if (sourceData[key] !== undefined) {
          if (key === 'skills') {
            // Handle skills - support both array and string formats
            let skillsArray = [];
            if (Array.isArray(sourceData[key])) {
              skillsArray = sourceData[key];
            } else if (typeof sourceData[key] === 'string' && sourceData[key].trim()) {
              skillsArray = sourceData[key].split(',').map(s => s.trim()).filter(s => s);
            }

            // Convert to skillsList for the form, preserving skill object data
            editData.skillsList = skillsArray.map(skill => {
              // If skill is already an object with full data, preserve it
              if (typeof skill === 'object' && skill !== null && skill.name) {
                return {
                  name: skill.name,
                  type: skill.type || 'technical', // Preserve the actual type from database
                  level: skill.level || 3,
                  description: skill.description || '',
                  verified: skill.verified !== undefined ? skill.verified : true,
                  enabled: skill.enabled !== undefined ? skill.enabled : true,
                  approval_status: skill.approval_status || 'pending'
                };
              }
              // If skill is just a string (legacy format), default to technical
              return {
                name: typeof skill === 'string' ? skill : String(skill),
                type: 'technical', // Only default to technical for plain strings
                level: 3,
                description: '',
                verified: true,
                enabled: true,
                approval_status: 'pending'
              };
            });
          } else {
            // Only join arrays for configured "tags" fields (keep galleryImages, tech_stack, etc. as arrays)
            const isTagsField = config.fields.some(f => f.name === key && f.type === 'tags');
            editData[key] = isTagsField && Array.isArray(sourceData[key])
              ? sourceData[key].join(", ")
              : sourceData[key];
          }
        }
      });

      // Special field mapping for training data
      if (type === 'training') {
        // Ensure numeric fields are properly set
        if (sourceData.completedModules !== undefined) {
          editData.completedModules = sourceData.completedModules || 0;
        }
        if (sourceData.totalModules !== undefined) {
          editData.totalModules = sourceData.totalModules || 0;
        }
        if (sourceData.hoursSpent !== undefined) {
          editData.hoursSpent = sourceData.hoursSpent || 0;
        }

        // Ensure skills are properly loaded for training
        if (sourceData.skills && Array.isArray(sourceData.skills) && sourceData.skills.length > 0) {
          editData.skillsList = sourceData.skills.map(skill => {
            if (typeof skill === 'object' && skill !== null && skill.name) {
              return {
                name: skill.name,
                type: skill.type || 'technical',
                level: skill.level || 3,
                description: skill.description || '',
                verified: skill.verified !== undefined ? skill.verified : true,
                enabled: skill.enabled !== undefined ? skill.enabled : true,
                approval_status: skill.approval_status || 'pending'
              };
            }
            return {
              name: typeof skill === 'string' ? skill : String(skill),
              type: 'technical',
              level: 3,
              description: '',
              verified: true,
              enabled: true,
              approval_status: 'pending'
            };
          });
        } else if (!editData.skillsList) {
          editData.skillsList = [];
        }
      }

      // Special handling for skills: ensure correct field mapping
      if (type === 'skills' || type === 'technicalSkills' || type === 'softSkills') {
        // If item has rating, use it for the rating field
        if (sourceData.rating !== undefined) {
          editData.rating = String(sourceData.rating);
        }
        // If item has level as text, use it for the level field
        if (sourceData.level && typeof sourceData.level === 'string') {
          editData.level = sourceData.level;
        }
      }

      setFormData(editData);
    } else {
      // Add mode - reset to defaults
      const defaults = config.getDefaultValues();
      // Ensure skillsList is always an array for skills_manager fields
      if (!defaults.skillsList) {
        defaults.skillsList = [];
      }
      setFormData(defaults);
    }
  }, [item, isOpen, config, type]);

  const galleryImagesKey = JSON.stringify(formData.galleryImages);

  // Resolve stored R2 gallery image URLs incrementally through /api/storage/document-access
  // so changing one item never clears/re-downloads already-cached previews.
  // Videos are fetched lazily only when the user clicks "Click to preview".
  useEffect(() => {
    if (!isOpen) {
      setResolvedGalleryUrls({});
      setFailedGalleryUrls({});
      setLoadingVideoPreview(false);
      setPreviewMedia(null);
      return;
    }

    const activeCandidates = [
      formData.galleryCoverImage,
      ...(Array.isArray(formData.galleryImages) ? formData.galleryImages : []),
    ].filter((u) => isStorageMediaUrl(u));
    const activeSet = new Set(activeCandidates);

    // Prune cached blobs for URLs removed while the modal stays open
    const keepForVideo = formData.galleryVideoUrl;
    const prunedKeys = [];
    resolvedCacheRef.current.forEach((blobUrl, cachedUrl) => {
      if (!activeSet.has(cachedUrl) && cachedUrl !== keepForVideo) {
        URL.revokeObjectURL(blobUrl);
        resolvedCacheRef.current.delete(cachedUrl);
        prunedKeys.push(cachedUrl);
      }
    });
    if (prunedKeys.length > 0) {
      setResolvedGalleryUrls((prev) => {
        const next = { ...prev };
        prunedKeys.forEach((k) => { delete next[k]; });
        return next;
      });
    }

    const imagesPreviews =
      formData.galleryImages_previews &&
      typeof formData.galleryImages_previews === 'object' &&
      !Array.isArray(formData.galleryImages_previews)
        ? formData.galleryImages_previews
        : {};

    const toFetch = [...activeSet].filter((url) => {
      if (url === formData.galleryCoverImage && formData.galleryCoverImage_preview) return false;
      if (imagesPreviews[url]) return false;
      if (resolvedCacheRef.current.has(url)) return false;
      if (failedCacheRef.current.has(url)) return false;
      if (inFlightFetchesRef.current.has(url)) return false;
      return true;
    });

    if (toFetch.length === 0) return;

    toFetch.forEach((url) => inFlightFetchesRef.current.add(url));

    Promise.all(
      toFetch.map(async (url) => {
        try {
          const blobUrl = await fetchGalleryBlobUrl(url);
          if (!isOpenRef.current) {
            URL.revokeObjectURL(blobUrl);
            return null;
          }
          resolvedCacheRef.current.set(url, blobUrl);
          return { url, blobUrl };
        } catch (err) {
          logger.warn('Failed to resolve gallery image URL', { url, error: err?.message });
          if (isOpenRef.current) {
            failedCacheRef.current.add(url);
          }
          return { url, error: true };
        } finally {
          inFlightFetchesRef.current.delete(url);
        }
      })
    ).then((results) => {
      if (!isOpenRef.current) return;
      const nextResolved = {};
      const nextFailed = {};
      results.forEach((entry) => {
        if (!entry) return;
        if (entry.blobUrl) nextResolved[entry.url] = entry.blobUrl;
        if (entry.error) nextFailed[entry.url] = true;
      });
      if (Object.keys(nextResolved).length > 0) {
        setResolvedGalleryUrls((prev) => ({ ...prev, ...nextResolved }));
      }
      if (Object.keys(nextFailed).length > 0) {
        setFailedGalleryUrls((prev) => ({ ...prev, ...nextFailed }));
      }
    });
  }, [
    isOpen,
    formData.galleryCoverImage,
    formData.galleryCoverImage_preview,
    formData.galleryVideoUrl,
    galleryImagesKey,
    formData.galleryImages_previews,
  ]);

  if (!config) {
    logger.error('Unknown profile type', { type });
    return null;
  }

  const Icon = config.icon;

  const handleInputChange = (field) => (e) => {
    const value = e.target.value;

    // Additional validation for date fields
    if (e.target.type === 'date' && value) {
      const today = new Date().toISOString().split('T')[0];

      // Validate start dates and issue dates cannot be in future
      if ((field === 'startDate' || field === 'start_date' || field === 'issuedOn') && value > today) {
        toast.error("Date cannot be in the future.");
        return; // Don't update the state
      }

      // Validate end date is not before start date
      if (field === 'endDate' || field === 'end_date') {
        const startDateValue = formData.startDate || formData.start_date;
        if (startDateValue && value < startDateValue) {
          toast.error("End date cannot be before start date.");
          return; // Don't update the state
        }
        if (value > today) {
          toast.error("End date cannot be in the future.");
          return; // Don't update the state
        }
      }

      // Validate expiry date is not before issue date
      if (field === 'expiryDate') {
        const issuedOnValue = formData.issuedOn;
        if (issuedOnValue && value < issuedOnValue) {
          toast.error("Expiry date cannot be before issue date.");
          return; // Don't update the state
        }
      }
    }

    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const validateForm = () => {
    // Check required fields
    const requiredFields = config.fields.filter(f => f.required);
    for (const field of requiredFields) {
      if (!formData[field.name]?.toString().trim()) {
        toast.error(`${field.label.replace(" *", "")} is required.`);
        return false;
      }
    }

    // Validate URL fields
    const urlFields = config.fields.filter(f => f.type === "url");
    for (const field of urlFields) {
      const value = formData[field.name];
      if (value && !isValidUrl(value)) {
        toast.error(`${field.label} must be a valid URL (e.g., https://example.com)`);
        return false;
      }
    }

    return true;
  };

  // Skills management functions
  const addSkill = () => {
    const skillName = formData.newSkillName?.trim();
    if (!skillName) {
      toast.error("Please enter a skill name.");
      return;
    }

    // Check for duplicate skills
    const existingSkills = formData.skillsList || [];
    if (existingSkills.some(skill => skill.name.toLowerCase() === skillName.toLowerCase())) {
      toast.error("This skill has already been added.");
      return;
    }

    const newSkill = {
      name: skillName,
      type: formData.newSkillType || config.getDefaultValues().type || 'technical',
      level: parseInt(formData.newSkillLevel || '3'),
      description: formData.newSkillDescription?.trim() || '',
      verified: true,
      enabled: true,
      approval_status: 'pending'
    };

    setFormData(prev => {
      const newSkillsList = [...(prev.skillsList || []), newSkill];

      return {
        ...prev,
        skillsList: newSkillsList,
        newSkillName: '',
        newSkillType: config.getDefaultValues().type || 'technical',
        newSkillLevel: '3',
        newSkillDescription: ''
      };
    });

    toast.success(`${skillName} has been added to your skills.`);
  };

  const removeSkill = (index) => {
    const skillToRemove = formData.skillsList?.[index];

    setFormData(prev => {
      const newSkillsList = prev.skillsList?.filter((_, i) => i !== index) || [];
      return {
        ...prev,
        skillsList: newSkillsList
      };
    });

    // Show toast notification
    if (skillToRemove) {
      toast.success(`${skillToRemove.name} has been removed from your skills.`);
    }
  };

  // Process form data and return the processed item
  const processFormData = useCallback(() => {
    const processedData = { ...formData };
    Object.keys(processedData).forEach(key => {
      if (key.endsWith('_preview') || key.endsWith('_previews')) {
        delete processedData[key];
      }
    });

    // Process special field types
    config.fields.forEach(field => {
      if (field.type === "tags" && typeof processedData[field.name] === "string") {
        processedData[field.name] = parseSkills(processedData[field.name]);
      }
      if (field.type === "skills_manager") {
        // Send the full skillsList with type information, not just names

        // Keep the full skill objects for the training update function
        processedData.skills = Array.isArray(processedData.skillsList)
          ? processedData.skillsList
          : [];

        // Set the field name to the full skills array
        processedData[field.name] = processedData.skills;
      }
      if (field.type === "number") {
        processedData[field.name] = parsePositiveNumber(processedData[field.name]);
      }
      // Gallery fields — keep arrays as arrays, booleans as booleans
      if (field.type === "multi_image_upload") {
        if (!Array.isArray(processedData[field.name])) {
          processedData[field.name] = [];
        }
      }
      if (field.type === "checkbox") {
        processedData[field.name] = !!processedData[field.name];
      }
    });

    // Special processing for skills: map fields correctly to database
    if (type === 'skills' || type === 'technicalSkills' || type === 'softSkills') {
      // Map rating (1-5) to level field in database
      if (processedData.rating) {
        processedData.level = parseInt(processedData.rating) || 3;
      }

      // Map level text ("Intermediate", "Advanced") to proficiency_level field in database
      if (processedData.level && typeof processedData.level === 'string') {
        processedData.proficiency_level = processedData.level;
        // Set level to the rating value instead
        processedData.level = parseInt(processedData.rating) || 3;
      }
    }

    // Calculate duration for experience type or training type
    if (config.calculateDuration) {
      const startDate = processedData.start_date || processedData.startDate;
      const endDate = processedData.end_date || processedData.endDate;
      if (startDate) {
        processedData.duration = calculateDuration(startDate, endDate);
      }
    }

    // Calculate progress for training type
    if (config.hasProgress) {
      const completed = parsePositiveNumber(processedData.completedModules);
      const total = parsePositiveNumber(processedData.totalModules);
      processedData.progress = total > 0 ? calculateProgress(completed, total) : 0;

      // Auto-determine status based on modules
      if (total > 0 && completed >= total) {
        processedData.status = "completed";
        processedData.progress = 100;
      }
    }

    // Keep project alias fields in sync with edited form fields before saving
    if (type === 'projects') {
      const techArray = Array.isArray(processedData.technologies) ? processedData.technologies : [];
      processedData.tech_stack = techArray;
      processedData.tech = techArray;
      processedData.techStack = techArray;
      processedData.demo_link = processedData.demoUrl || '';
      processedData.demoLink = processedData.demoUrl || '';
      processedData.link = processedData.demoUrl || '';
      processedData.github_link = processedData.githubUrl || '';
      processedData.githubLink = processedData.githubUrl || '';
      processedData.github = processedData.githubUrl || '';
    }

    return processedData;
  }, [formData, config]);

  const handleSave = async () => {
    if (!validateForm()) return;

    setIsSaving(true);
    const processedData = processFormData();

    try {
      let savedItem;

      if (item) {
        // Edit mode - ONLY send the fields we want to update
        // CRITICAL: Do NOT spread the old item - it may have invalid fields

        // Define valid fields based on config
        const validFields = config.fields.map(f => f.name);
        const metadataFields = ['id', 'learner_id', 'created_at', 'approval_status', 'enabled'];

        // Build clean item with ONLY valid fields
        savedItem = {
          id: item.id,
          learner_id: item.learner_id,
          created_at: item.created_at,
          enabled: item.enabled !== false,
          ...processedData,
          updated_at: new Date().toISOString()
        };

        // Remove any undefined values
        Object.keys(savedItem).forEach(key => {
          if (savedItem[key] === undefined) {
            delete savedItem[key];
          }
        });

      } else {
        // Add mode - create new item
        savedItem = {
          ...processedData,
          id: generateUuid(),
          enabled: true,
          verified: false,
          approval_status: 'pending', // New items need approval
          created_at: new Date().toISOString(),
        };

      }

      const saveResult = await onSave(savedItem);
      
      // Check if save was successful. If gallery sync failed (success: false, partial: true),
      // stay open so user can retry without losing form state or orphaning R2 uploads
      if (saveResult?.success === false) {
        logger.warn('Save failed with partial state', saveResult);
        return; // Stay open, let user retry
      }
      
      savedSessionRef.current = true;
      uploadedSessionUrlsRef.current.clear();
      onClose();
    } catch (error) {
      logger.error('Error saving profile item', error);
      toast.error("Failed to save. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  // ── Gallery Upload Helper ────────────────────────────────────────
  // Uploads a file to R2 via existing /api/storage/upload endpoint
  const uploadGalleryFile = async (file, uploadContext, galleryContentType) => {
    const formPayload = new FormData();
    formPayload.append('file', file);
    formPayload.append('filename', file.name);
    formPayload.append('context', uploadContext);
    formPayload.append('galleryContentType', galleryContentType);

    // Use ssoClient.fetch — automatically attaches JWT auth token
    const res = await ssoClient.fetch('/api/storage/upload', {
      method: 'POST',
      body: formPayload,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Upload failed');
    }
    const json = await res.json();
    return json.url;
  };

  const handleGalleryCoverUpload = async (field, file) => {
    if (!file) return;
    try {
      toast.loading('Uploading cover image...', { id: 'cover-upload' });
      const url = await uploadGalleryFile(file, field.uploadContext, field.galleryContentType);
      if (!isOpenRef.current) {
        deleteFile(url).catch(() => {});
        toast.dismiss('cover-upload');
        return;
      }
      uploadedSessionUrlsRef.current.add(url);
      const previewUrl = createTrackedBlobUrl(file);
      const prevUrl = formDataRef.current[field.name];
      const prevPreview = formDataRef.current[`${field.name}_preview`];
      setFormData(prev => ({
        ...prev,
        [field.name]: url,                          // R2 URL — saved to DB
        [`${field.name}_preview`]: previewUrl,       // blob URL — for <img> preview only
      }));
      if (prevPreview && prevPreview !== previewUrl) {
        revokeTrackedBlobUrl(prevPreview);
      }
      if (prevUrl && prevUrl !== url) {
        deleteSessionUpload(prevUrl);
      }
      toast.success('Cover image uploaded!', { id: 'cover-upload' });
    } catch (err) {
      toast.error(err.message || 'Cover image upload failed', { id: 'cover-upload' });
    }
  };

  const handleGalleryImagesUpload = async (field, files) => {
    const fileArray = Array.from(files || []);
    if (fileArray.length === 0) return;

    const maxFiles = field.maxFiles || 10;
    const currentCount = Array.isArray(formData[field.name]) ? formData[field.name].length : 0;
    const remaining = maxFiles - currentCount;
    if (fileArray.length > remaining) {
      toast.error(`You can only add ${Math.max(0, remaining)} more image(s). Max ${maxFiles} total.`);
      return;
    }

    toast.loading('Uploading images...', { id: 'images-upload' });

    const results = new Array(fileArray.length);
    let nextIndex = 0;
    const concurrency = Math.min(3, fileArray.length);

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (nextIndex < fileArray.length) {
          const idx = nextIndex;
          nextIndex += 1;
          const file = fileArray[idx];
          try {
            const url = await uploadGalleryFile(file, field.uploadContext, field.galleryContentType);
            results[idx] = { status: 'fulfilled', file, url };
          } catch (err) {
            results[idx] = { status: 'rejected', file, error: err };
          }
        }
      })
    );

    const succeeded = results.filter((r) => r?.status === 'fulfilled' && r.url);
    const failed = results.filter((r) => r?.status === 'rejected' || !r?.url);

    if (succeeded.length > 0) {
      if (!isOpenRef.current) {
        succeeded.forEach((entry) => {
          deleteFile(entry.url).catch(() => {});
        });
        toast.dismiss('images-upload');
        return;
      }
      const currentUrls = Array.isArray(formDataRef.current[field.name])
        ? formDataRef.current[field.name]
        : [];
      const availableSlots = Math.max(0, maxFiles - currentUrls.length);
      const accepted = succeeded.slice(0, availableSlots);
      const dropped = succeeded.slice(availableSlots);

      dropped.forEach((entry) => {
        deleteFile(entry.url).catch((err) => {
          logger.warn('Failed to cleanup overflow R2 upload', { url: entry.url, error: err?.message });
        });
      });

      if (accepted.length > 0) {
        const acceptedPreviews = accepted.map((entry) => {
          uploadedSessionUrlsRef.current.add(entry.url);
          return createTrackedBlobUrl(entry.file);
        });
        setFormData(prev => {
          const prevUrls = Array.isArray(prev[field.name]) ? prev[field.name] : [];
          const rawPreviews = prev[`${field.name}_previews`];
          const prevPreviews =
            rawPreviews && typeof rawPreviews === 'object' && !Array.isArray(rawPreviews)
              ? { ...rawPreviews }
              : {};
          accepted.forEach((entry, idx) => {
            prevPreviews[entry.url] = acceptedPreviews[idx];
          });
          return {
            ...prev,
            [field.name]: [...prevUrls, ...accepted.map((entry) => entry.url)],
            [`${field.name}_previews`]: prevPreviews,
          };
        });
      }
    }

    if (failed.length === 0) {
      toast.success(`${succeeded.length} image(s) uploaded!`, { id: 'images-upload' });
    } else if (succeeded.length > 0) {
      const failedNames = failed.map((entry) => entry.file?.name || 'image').slice(0, 3).join(', ');
      toast.error(
        `${succeeded.length} uploaded, ${failed.length} failed (${failedNames}${failed.length > 3 ? '...' : ''})`,
        { id: 'images-upload' }
      );
    } else {
      toast.error(failed[0]?.error?.message || 'Image upload failed', { id: 'images-upload' });
    }
  };

  const handleGalleryVideoUpload = async (field, file) => {
    if (!file) return;
    try {
      toast.loading('Uploading video...', { id: 'video-upload' });
      const url = await uploadGalleryFile(file, field.uploadContext, field.galleryContentType);
      if (!isOpenRef.current) {
        deleteFile(url).catch(() => {});
        toast.dismiss('video-upload');
        return;
      }
      uploadedSessionUrlsRef.current.add(url);
      const previewUrl = createTrackedBlobUrl(file);
      const prevUrl = formDataRef.current[field.name];
      const prevPreview = formDataRef.current[`${field.name}_preview`];
      setFormData(prev => ({
        ...prev,
        [field.name]: url,
        [`${field.name}_preview`]: previewUrl,
      }));
      if (prevPreview && prevPreview !== previewUrl) {
        revokeTrackedBlobUrl(prevPreview);
      }
      if (prevUrl && prevUrl !== url) {
        deleteSessionUpload(prevUrl);
      }
      toast.success('Video uploaded!', { id: 'video-upload' });
    } catch (err) {
      toast.error(err.message || 'Video upload failed', { id: 'video-upload' });
    }
  };

  const removeGallerySingleMedia = (fieldName) => {
    const prevUrl = formDataRef.current[fieldName];
    const prevPreview = formDataRef.current[`${fieldName}_preview`];
    setFormData(prev => ({ ...prev, [fieldName]: '', [`${fieldName}_preview`]: '' }));
    revokeTrackedBlobUrl(prevPreview);
    if (prevUrl && resolvedCacheRef.current.has(prevUrl)) {
      URL.revokeObjectURL(resolvedCacheRef.current.get(prevUrl));
      resolvedCacheRef.current.delete(prevUrl);
      setResolvedGalleryUrls((prev) => {
        const next = { ...prev };
        delete next[prevUrl];
        return next;
      });
    }
    deleteSessionUpload(prevUrl);
  };

  const openGalleryVideoPreview = async (storedVideoUrl, previewVideoUrl, label) => {
    const readyUrl = previewVideoUrl || resolvedCacheRef.current.get(storedVideoUrl) || (!isStorageMediaUrl(storedVideoUrl) ? storedVideoUrl : null);
    if (readyUrl) {
      setPreviewMedia({ type: 'video', url: readyUrl, title: label || 'Demo Video' });
      return;
    }
    if (loadingVideoPreview) return;

    setLoadingVideoPreview(true);
    try {
      const blobUrl = await fetchGalleryBlobUrl(storedVideoUrl, { timeoutMs: 60000 });
      if (!isOpenRef.current) {
        URL.revokeObjectURL(blobUrl);
        return;
      }
      resolvedCacheRef.current.set(storedVideoUrl, blobUrl);
      setResolvedGalleryUrls((prev) => ({ ...prev, [storedVideoUrl]: blobUrl }));
      setPreviewMedia({ type: 'video', url: blobUrl, title: label || 'Demo Video' });
    } catch (err) {
      logger.warn('Failed to load video preview', { url: storedVideoUrl, error: err?.message });
      toast.error('Failed to load video preview. Please try again.');
    } finally {
      setLoadingVideoPreview(false);
    }
  };

  const removeGalleryImage = (fieldName, index) => {
    const currentUrls = Array.isArray(formDataRef.current[fieldName]) ? formDataRef.current[fieldName] : [];
    const removedUrl = currentUrls[index];
    const nextUrlsSnapshot = currentUrls.filter((_, i) => i !== index);
    const rawPreviewsSnapshot = formDataRef.current[`${fieldName}_previews`];
    const removedPreview =
      rawPreviewsSnapshot && typeof rawPreviewsSnapshot === 'object' && !Array.isArray(rawPreviewsSnapshot)
        ? rawPreviewsSnapshot[removedUrl]
        : undefined;

    setFormData(prev => {
      const prevUrls = Array.isArray(prev[fieldName]) ? prev[fieldName] : [];
      const nextUrls = prevUrls.filter((_, i) => i !== index);
      const rawPreviews = prev[`${fieldName}_previews`];
      const nextPreviews =
        rawPreviews && typeof rawPreviews === 'object' && !Array.isArray(rawPreviews)
          ? { ...rawPreviews }
          : {};
      if (removedUrl && !nextUrls.includes(removedUrl)) {
        delete nextPreviews[removedUrl];
      }
      return {
        ...prev,
        [fieldName]: nextUrls,
        [`${fieldName}_previews`]: nextPreviews,
      };
    });

    if (removedUrl && !nextUrlsSnapshot.includes(removedUrl)) {
      revokeTrackedBlobUrl(removedPreview);
      deleteSessionUpload(removedUrl);
    }
  };
  // ─────────────────────────────────────────────────────────────────

  const renderField = (field) => {
    // Check if field should be disabled based on dependency
    if (field.dependsOn) {
      const dependentValue = formData[field.dependsOn.field];
      if (dependentValue !== field.dependsOn.value) {
        return null;
      }
    }

    const commonProps = {
      id: field.name,
      value: formData[field.name] || "",
      onChange: handleInputChange(field.name),
      placeholder: field.placeholder,
      disabled: field.disabled,
      className: "bg-white",
    };

    switch (field.type) {
      case "textarea":
        return <Textarea {...commonProps} rows={3} />;
      case "select":
        return (
          <select {...commonProps} className="flex h-9 w-full rounded-md border border-input bg-white px-3 py-1 text-sm">
            {field.options.map(opt => (
              <option key={opt} value={opt}>{opt.charAt(0).toUpperCase() + opt.slice(1)}</option>
            ))}
          </select>
        );
      case "date":
        // Add date validation for start and end dates
        const dateProps = { ...commonProps };

        // For start date: max is today (cannot select future dates)
        if (field.name === 'startDate' || field.name === 'start_date') {
          dateProps.max = new Date().toISOString().split('T')[0];
        }

        // For end date: min is start date, max is today
        if (field.name === 'endDate' || field.name === 'end_date') {
          const startDateValue = formData.startDate || formData.start_date;
          if (startDateValue) {
            dateProps.min = startDateValue;
          }
          dateProps.max = new Date().toISOString().split('T')[0];
        }

        // For certificates: issuedOn cannot be in the future
        if (field.name === 'issuedOn') {
          dateProps.max = new Date().toISOString().split('T')[0];
        }

        // For certificates: expiryDate must be after issuedOn
        if (field.name === 'expiryDate') {
          const issuedOnValue = formData.issuedOn;
          if (issuedOnValue) {
            dateProps.min = issuedOnValue;
          }
          // Expiry date can be in the future (no max constraint)
        }

        return <Input {...dateProps} type="date" />;
      case "number":
        return <Input {...commonProps} type="number" min="0" />;
      case "url":
        return <Input {...commonProps} type="url" />;
      case "tags":
        return <Textarea {...commonProps} rows={2} />;
      case "checkbox":
        return (
          <div className="flex items-center gap-3 p-3 bg-purple-50 border border-purple-200 rounded-lg">
            <input
              type="checkbox"
              id={field.name}
              checked={!!formData[field.name]}
              onChange={(e) => setFormData(prev => ({ ...prev, [field.name]: e.target.checked }))}
              className="w-4 h-4 accent-purple-600 cursor-pointer"
            />
            <div>
              <label htmlFor={field.name} className="text-sm font-medium text-purple-800 cursor-pointer">
                {field.label}
              </label>
              {field.helpText && (
                <p className="text-xs text-purple-600 mt-0.5">{field.helpText}</p>
              )}
            </div>
          </div>
        );
      case "image_upload": {
        const storedUrl = formData[field.name];
        const previewUrl = formData[`${field.name}_preview`];
        const resolvedUrl = previewUrl || resolvedGalleryUrls[storedUrl] || (!isStorageMediaUrl(storedUrl) || failedGalleryUrls[storedUrl] ? storedUrl : null);
        return (
          <div className="space-y-2">
            {storedUrl && storedUrl !== '' ? (
              <div className="relative group w-full h-32 rounded-lg overflow-hidden border border-gray-200">
                {resolvedUrl ? (
                  <img
                    src={resolvedUrl}
                    alt="Cover"
                    onClick={() => setPreviewMedia({ type: 'image', url: resolvedUrl, title: field.label || 'Cover Image' })}
                    className="w-full h-full object-cover cursor-pointer hover:opacity-90 transition-opacity"
                  />
                ) : (
                  <div className="w-full h-full bg-gray-100 animate-pulse" />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeGallerySingleMedia(field.name);
                  }}
                  className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center w-full h-24 border-2 border-dashed border-purple-200 rounded-lg cursor-pointer bg-purple-50 hover:bg-purple-100 transition-colors">
                <Image className="w-6 h-6 text-purple-400 mb-1" />
                <span className="text-xs text-purple-600 font-medium">Click to upload cover image</span>
                <span className="text-xs text-gray-400 mt-0.5">{field.helpText}</span>
                <input
                  type="file"
                  accept={field.accept}
                  className="hidden"
                  onChange={(e) => handleGalleryCoverUpload(field, e.target.files?.[0])}
                />
              </label>
            )}
          </div>
        );
      }
      case "multi_image_upload":
        return (
          <div className="space-y-2">
            {/* Uploaded images grid */}
            {Array.isArray(formData[field.name]) && formData[field.name].length > 0 && (
              <div className="grid grid-cols-4 gap-2">
                {formData[field.name].map((url, idx) => {
                  const previewMap = formData[`${field.name}_previews`];
                  const previewUrl =
                    previewMap && typeof previewMap === 'object' && !Array.isArray(previewMap)
                      ? previewMap[url]
                      : undefined;
                  const resolvedUrl = previewUrl || resolvedGalleryUrls[url] || (!isStorageMediaUrl(url) || failedGalleryUrls[url] ? url : null);
                  return (
                    <div key={idx} className="relative group h-16 rounded-lg overflow-hidden border border-gray-200">
                      {resolvedUrl ? (
                        <img
                          src={resolvedUrl}
                          alt={`gallery-${idx}`}
                          onClick={() => setPreviewMedia({ type: 'image', url: resolvedUrl, title: `Screenshot ${idx + 1}` })}
                          className="w-full h-full object-cover cursor-pointer hover:opacity-90 transition-opacity"
                        />
                      ) : (
                        <div className="w-full h-full bg-gray-100 animate-pulse" />
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeGalleryImage(field.name, idx);
                        }}
                        className="absolute top-0.5 right-0.5 bg-red-500 text-white rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {/* Upload more */}
            {(!Array.isArray(formData[field.name]) || formData[field.name].length < (field.maxFiles || 10)) && (
              <label className="flex flex-col items-center justify-center w-full h-16 border-2 border-dashed border-purple-200 rounded-lg cursor-pointer bg-purple-50 hover:bg-purple-100 transition-colors">
                <Upload className="w-5 h-5 text-purple-400 mb-0.5" />
                <span className="text-xs text-purple-600 font-medium">
                  Add screenshots ({(Array.isArray(formData[field.name]) ? formData[field.name].length : 0)}/{field.maxFiles || 10})
                </span>
                <input
                  type="file"
                  accept={field.accept}
                  multiple
                  className="hidden"
                  onChange={(e) => handleGalleryImagesUpload(field, e.target.files)}
                />
              </label>
            )}
            {field.helpText && <p className="text-xs text-gray-400">{field.helpText}</p>}
          </div>
        );
      case "video_upload": {
        const storedVideoUrl = formData[field.name];
        const previewVideoUrl = formData[`${field.name}_preview`];
        return (
          <div className="space-y-2">
            {storedVideoUrl ? (
              <div className="flex items-center gap-3 p-3 bg-purple-50 border border-purple-200 rounded-lg">
                <button
                  type="button"
                  disabled={loadingVideoPreview}
                  onClick={() => openGalleryVideoPreview(storedVideoUrl, previewVideoUrl, field.label)}
                  className="flex items-center gap-3 flex-1 min-w-0 text-left disabled:opacity-60 cursor-pointer"
                >
                  <Video className="w-5 h-5 text-purple-500 flex-shrink-0" />
                  <span className="text-xs text-purple-700 truncate flex-1">
                    {loadingVideoPreview ? 'Loading video preview...' : 'Video uploaded ✓ (Click to preview)'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => removeGallerySingleMedia(field.name)}
                  className="text-red-400 hover:text-red-600"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center w-full h-20 border-2 border-dashed border-purple-200 rounded-lg cursor-pointer bg-purple-50 hover:bg-purple-100 transition-colors">
                <Video className="w-6 h-6 text-purple-400 mb-1" />
                <span className="text-xs text-purple-600 font-medium">Click to upload demo video</span>
                <span className="text-xs text-gray-400 mt-0.5">{field.helpText}</span>
                <input
                  type="file"
                  accept={field.accept}
                  className="hidden"
                  onChange={(e) => handleGalleryVideoUpload(field, e.target.files?.[0])}
                />
              </label>
            )}
          </div>
        );
      }
      case "skills_manager":
        return (
          <div className="space-y-4 pb-2">
            {/* Current Skills Display */}
            {Array.isArray(formData.skillsList) && formData.skillsList.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold text-gray-800">Current Skills</div>
                  <div className="text-xs text-gray-500 bg-gray-100 px-2 py-1 rounded-full">
                    {Array.isArray(formData.skillsList) ? formData.skillsList.length : 0} skill{(Array.isArray(formData.skillsList) ? formData.skillsList.length : 0) !== 1 ? 's' : ''}
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto">
                  {Array.isArray(formData.skillsList) ? formData.skillsList.map((skill, index) => (
                    <div key={index} className="flex items-center justify-between p-3 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg hover:shadow-sm transition-all">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-sm font-semibold text-blue-900">{skill.name}</span>
                          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${skill.type === 'technical'
                            ? 'bg-purple-100 text-purple-700'
                            : 'bg-green-100 text-green-700'
                            }`}>
                            {skill.type === 'technical' ? 'Technical' : 'Soft Skill'}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-xs text-gray-600">
                          <div className="flex items-center gap-1">
                            <span>Level:</span>
                            <div className="flex gap-0.5">
                              {[1, 2, 3, 4, 5].map(level => (
                                <div
                                  key={level}
                                  className={`w-2 h-2 rounded-full ${level <= (skill.level || 3)
                                    ? 'bg-blue-500'
                                    : 'bg-gray-200'
                                    }`}
                                />
                              ))}
                            </div>
                            <span className="ml-1 font-medium">({skill.level || 3}/5)</span>
                          </div>
                        </div>
                        {skill.description && (
                          <p className="text-xs text-gray-600 mt-1 line-clamp-1">{skill.description}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSkill(index)}
                        className="ml-3 p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-all flex-shrink-0"
                        title="Remove skill"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )) : []}
                </div>
              </div>
            )}

            {/* Add New Skill Form */}
            <div className="border-2 border-dashed border-gray-200 rounded-lg p-4 bg-gray-50/50 hover:bg-gray-50 transition-colors">
              <div className="flex items-center gap-2 mb-3">
                <Plus className="w-4 h-4 text-gray-600" />
                <div className="text-sm font-semibold text-gray-800">Add New Skill</div>
              </div>

              <div className="space-y-3">
                {/* Skill Name */}
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Skill Name *</label>
                  <input
                    type="text"
                    placeholder="e.g., JavaScript, Communication, Project Management"
                    value={formData.newSkillName || ""}
                    onChange={(e) => setFormData(prev => ({ ...prev, newSkillName: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                  />
                </div>

                {/* Type and Level Row */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Type</label>
                    <select
                      value={formData.newSkillType || "soft"}
                      onChange={(e) => setFormData(prev => ({ ...prev, newSkillType: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                    >
                      <option value="soft">Soft Skill</option>
                      <option value="technical">Technical</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Proficiency Level</label>
                    <select
                      value={formData.newSkillLevel || "3"}
                      onChange={(e) => setFormData(prev => ({ ...prev, newSkillLevel: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                    >
                      <option value="1">Level 1 - Beginner</option>
                      <option value="2">Level 2 - Basic</option>
                      <option value="3">Level 3 - Intermediate</option>
                      <option value="4">Level 4 - Advanced</option>
                      <option value="5">Level 5 - Expert</option>
                    </select>
                  </div>
                </div>

                {/* Description */}
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Description (Optional)</label>
                  <input
                    type="text"
                    placeholder="Brief description of your experience with this skill"
                    value={formData.newSkillDescription || ""}
                    onChange={(e) => setFormData(prev => ({ ...prev, newSkillDescription: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                  />
                </div>

                {/* Add Button */}
                <button
                  type="button"
                  onClick={addSkill}
                  disabled={!formData.newSkillName?.trim()}
                  className={`w-full py-2.5 px-4 rounded-lg text-sm font-semibold transition-all ${formData.newSkillName?.trim()
                    ? 'bg-blue-600 text-white hover:bg-blue-700 hover:shadow-md'
                    : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                    }`}
                >
                  <Plus className="w-4 h-4 inline mr-2" />
                  Add Skill
                </button>
              </div>
            </div>

            {/* Empty State */}
            {(!Array.isArray(formData.skillsList) || formData.skillsList.length === 0) && (
              <div className="text-center py-6 text-gray-500">
                <Briefcase className="w-8 h-8 mx-auto mb-2 text-gray-300" />
                <p className="text-sm">No skills added yet</p>
                <p className="text-xs text-gray-400">Add skills to showcase your expertise</p>
              </div>
            )}
          </div>
        );
      default:
        return <Input {...commonProps} type="text" />;
    }
  };

  // ── Gallery Section Separator ─────────────────────────────────────
  // Renders a visual separator before the first gallery field
  const renderGallerySeparator = () => (
    <div className="md:col-span-2 mt-2 mb-1">
      <div className="flex-1 h-px bg-purple-200" />
    </div>
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl w-full h-screen sm:h-4/6 flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="flex-shrink-0 px-6 pt-6 pb-4 border-b border-gray-100">
          <DialogTitle className="flex items-center gap-2 text-lg">
            {Icon && <Icon className="w-5 h-5 text-blue-600" />}
            {item ? `Edit ${config.title}` : `Add ${config.title}`}
          </DialogTitle>
        </DialogHeader>

        {/* Scrollable Content Area */}
        <div className="flex-1 overflow-y-auto px-6 py-4 pb-6 min-h-0">
          <div className="space-y-5 pt-2">
            {/* Pending Approval Note */}
            {item && item._hasPendingEdit && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                <strong>Note:</strong> Your changes are saved but pending approval. The dashboard shows the verified version until approved.
              </div>
            )}

            {/* Form Fields */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {config.fields.map((field, fieldIndex) => {
                const renderedField = renderField(field);
                if (!renderedField) return null;

                // Show gallery separator before first gallery field
                const isFirstGalleryField = field.galleryField &&
                  !config.fields.slice(0, fieldIndex).some(f => f.galleryField);

                return (
                  <div key={field.name} className={
                    field.type === "textarea" ||
                    field.type === "tags" ||
                    field.type === "skills_manager" ||
                    field.type === "checkbox" ||
                    field.type === "image_upload" ||
                    field.type === "multi_image_upload" ||
                    field.type === "video_upload"
                      ? "md:col-span-2"
                      : ""
                  }>
                    {isFirstGalleryField && renderGallerySeparator()}
                    {field.type !== 'checkbox' && (
                      <Label htmlFor={field.name} className="text-sm font-medium text-gray-700 mb-1.5 block">
                        {field.label}
                        {field.helpText && field.type !== 'image_upload' && field.type !== 'multi_image_upload' && field.type !== 'video_upload' && (
                          <span className="text-xs text-gray-400 font-normal ml-2">{field.helpText}</span>
                        )}
                      </Label>
                    )}
                    {renderedField}
                  </div>
                );
              })}
            </div>

            {/* Progress Preview for Training */}
            {config.hasProgress && (
              <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Progress Preview</span>
                  <span className="text-blue-600 font-semibold">
                    {calculateProgress(
                      parsePositiveNumber(formData.completedModules),
                      parsePositiveNumber(formData.totalModules)
                    )}%
                  </span>
                </div>
                <Progress value={calculateProgress(
                  parsePositiveNumber(formData.completedModules),
                  parsePositiveNumber(formData.totalModules)
                )} className="h-2" />
                <p className="text-xs text-gray-500">Progress is calculated from completed/total modules</p>
              </div>
            )}
          </div>
        </div>

        {/* Fixed Action Buttons at Bottom */}
        <div className="flex-shrink-0 flex flex-col sm:flex-row gap-2 px-4 py-4 border-t border-gray-200 bg-white shadow-md">
          <Button
            onClick={handleSave}
            disabled={isSaving}
            className="flex-1 min-w-0 bg-blue-600 hover:bg-blue-700 text-white h-11 text-sm"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 flex-shrink-0 animate-spin" />
                <span className="truncate">Saving...</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4 mr-2 flex-shrink-0" />
                <span className="truncate">{item ? `Update ${config.title}` : `Add ${config.title}`}</span>
              </>
            )}
          </Button>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isSaving}
            className="flex-shrink-0 px-4 h-11 text-sm"
          >
            Cancel
          </Button>
        </div>

        {/* Centered Image / Video Preview Lightbox */}
        <Dialog open={!!previewMedia} onOpenChange={(open) => !open && setPreviewMedia(null)}>
          <DialogContent className="max-w-3xl w-full p-0 overflow-hidden bg-black/95 border-gray-800">
            <DialogHeader className="flex flex-row items-center justify-between px-4 py-3 border-b border-gray-800">
              <DialogTitle className="text-sm font-medium text-white">
                {previewMedia?.title || 'Preview'}
              </DialogTitle>
              <button
                type="button"
                onClick={() => setPreviewMedia(null)}
                className="text-gray-300 hover:text-white p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </DialogHeader>
            <div className="flex items-center justify-center p-4 max-h-[80vh] bg-black">
              {previewMedia?.type === 'video' ? (
                <video
                  src={previewMedia.url}
                  controls
                  autoPlay
                  className="max-h-[72vh] max-w-full rounded"
                />
              ) : previewMedia?.type === 'image' ? (
                <img
                  src={previewMedia.url}
                  alt={previewMedia.title || 'Preview'}
                  className="max-h-[72vh] max-w-full object-contain rounded"
                />
              ) : null}
            </div>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
};

export default ProfileItemModal;