
import { useState, useEffect } from 'react';
import { apiPost } from '@/shared/api/apiClient';

export const useLearnerProjects = (learnerId, enabled = true) => {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchProjects = async () => {
    if (!learnerId || !enabled) return;

    try {
      setLoading(true);
      setError(null);

      const result = await apiPost('/learner-profile/actions', {
        action: 'fetch-projects', learnerId,
      });
      const data = result?.data || [];

      const transformedData = data.map(item => ({
        id: item.id,
        title: item.title || item.name,
        description: item.description,
        role: item.role,
        status: item.status || 'completed',
        startDate: item.start_date,
        endDate: item.end_date,
        duration: item.duration,
        organization: item.organization,
        tech: item.tech_stack || [],
        techStack: item.tech_stack || [],
        technologies: item.tech_stack || [],
        skills: item.skills_used || [],
        // Demo Link mappings
        demoLink: item.demo_link,
        demoUrl: item.demo_link,
        demo_link: item.demo_link,
        link: item.demo_link,
        // GitHub Link mappings
        githubLink: item.github_link,
        githubUrl: item.github_link,
        github_link: item.github_link,
        github: item.github_link,
        github_url: item.github_link,
        // Other URLs
        certificateUrl: item.certificate_url,
        videoUrl: item.video_url,
        pptUrl: item.ppt_url,
        // Status and metadata
        approval_status: item.approval_status,
        verified: item.approval_status === 'approved' || item.approval_status === 'verified',
        processing: item.approval_status === 'pending',
        enabled: item.enabled !== false,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        verifiedAt: item.updated_at || item.created_at,
        // Versioning fields - IMPORTANT for pending approval display
        has_pending_edit: item.has_pending_edit || false,
        verified_data: item.verified_data,
        pending_edit_data: item.pending_edit_data,
        // Add flag for easy checking in components
        _hasPendingEdit: item.has_pending_edit === true,
        // Gallery Publication fields (TSD-1) — merged from gallery_publications table
        galleryCoverImage: item.galleryCoverImage || null,
        galleryImages: Array.isArray(item.galleryImages) ? item.galleryImages : [],
        galleryDescription: item.galleryDescription || null,
        galleryVideoUrl: item.galleryVideoUrl || null,
        gallery_status: item.gallery_status || null,
        enable_gallery: item.enable_gallery ?? true,
        gallery_publication_id: item.gallery_publication_id || null,
      }));

      setProjects(transformedData);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProjects();
  }, [learnerId, enabled]);

  const refresh = () => {
    fetchProjects();
  };

  return {
    projects,
    loading,
    error,
    refresh
  };
};