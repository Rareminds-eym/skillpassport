// @public-endpoint: Public gallery of approved, consented publications with non-PII display fields.
/**
 * Public Gallery Showcase Endpoint
 *
 * GET /api/public-gallery?limit=40
 *
 * Uses service_role on the server to read approved, consented gallery_publications
 * along with minimal non-PII learner display fields (short name, initials, profilePicture),
 * while respecting SkillPassport's server-only DB boundary on `learners`.
 * Always responds with Cache-Control: no-store so withdrawn consent takes effect immediately.
 */

import { getCorsHeaders } from '../../lib/cors';
import { apiError } from '../../lib/response';
import { createSupabaseAdminClient } from '../../lib/supabase';
import type { PagesFunction } from '../../lib/types';
import { R2Client } from '../storage/utils/r2-client';

function formatLearnerShortName(fullName?: string | null): string | null {
  const cleaned = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const parts = cleaned.split(' ');
  if (parts.length === 1) return parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return lastInitial ? `${parts[0]} ${lastInitial}.` : parts[0];
}

function getLearnerInitials(fullName?: string | null): string {
  const cleaned = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return 'LR';
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length >= 2) {
    return `${Array.from(parts[0])[0] || ''}${Array.from(parts[parts.length - 1])[0] || ''}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function isInternalR2Avatar(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^uploads\/[0-9a-f-]{36}\//i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.hostname === 'storage-sp.rareminds.in' ||
      parsed.hostname.endsWith('.r2.dev') ||
      /^\/uploads\/[0-9a-f-]{36}\//i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

function resolveAvatarUrl(rawUrl?: string | null, requestOrigin?: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (isInternalR2Avatar(trimmed)) {
    const key = R2Client.extractKeyFromUrl(trimmed);
    if (!key) return null;
    const base = requestOrigin ? requestOrigin.replace(/\/+$/, '') : '';
    return `${base}/api/public-gallery/asset?key=${encodeURIComponent(key)}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }

  return null;
}

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  try {
    const url = new URL(request.url);
    const rawLimit = parseInt(url.searchParams.get('limit') || '40', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 40;

    const supabaseAdmin = createSupabaseAdminClient(env);

    const activeRows: any[] = [];
    const batchSize = Math.min(200, limit * 2);
    const maxPages = 5;

    for (let page = 0; page < maxPages && activeRows.length < limit; page += 1) {
      const from = page * batchSize;
      const to = from + batchSize - 1;

      const { data: rows, error } = await supabaseAdmin
        .from('gallery_publications')
        .select(
          `
        id,
        content_type,
        user_id,
        gallery_cover_image,
        gallery_images,
        gallery_description,
        gallery_video_url,
        gallery_approved_at,
        projects (
          id,
          title,
          description,
          tech_stack,
          demo_link,
          github_link,
          enabled
        ),
        certificates (
          id,
          title,
          issuer,
          category,
          level,
          document_url,
          link,
          description,
          issued_on,
          enabled
        )
      `,
        )
        .eq('gallery_status', 'approved')
        .eq('enable_gallery', true)
        .order('gallery_approved_at', { ascending: false, nullsFirst: false })
        .range(from, to);

      if (error) {
        console.error('[PublicGallery] Query error:', error.message);
        return apiError(500, 'INTERNAL_ERROR', 'Failed to load public gallery', request);
      }

      const batch = (rows || []) as any[];
      for (const row of batch) {
        const isActive =
          row.content_type === 'project'
            ? Boolean(row.projects && row.projects.enabled !== false)
            : Boolean(row.certificates && row.certificates.enabled !== false);
        if (isActive) {
          activeRows.push(row);
          if (activeRows.length >= limit) break;
        }
      }

      if (batch.length < batchSize) break;
    }

    const userIds = Array.from(new Set(activeRows.map((r: any) => r.user_id).filter(Boolean)));
    const learnerByUserId = new Map<
      string,
      {
        name?: string | null;
        profilePicture?: string | null;
        state?: string | null;
        orgId?: string | null;
        fallbackOrgName?: string | null;
      }
    >();

    if (userIds.length > 0) {
      const { data: learners, error: learnerErr } = await supabaseAdmin
        .from('learners')
        .select('user_id, name, profilePicture, state, school_id, college_id, universityId, college_school_name, university, university_main')
        .in('user_id', userIds);

      if (learnerErr) {
        console.warn('[PublicGallery] Learner lookup warning:', learnerErr.message);
      } else {
        for (const l of learners || []) {
          if (l.user_id) {
            learnerByUserId.set(l.user_id, {
              name: l.name,
              profilePicture: l.profilePicture,
              state: l.state?.trim() || null,
              orgId: l.school_id || l.college_id || l.universityId || null,
              fallbackOrgName:
                l.college_school_name?.trim() ||
                l.university?.trim() ||
                l.university_main?.trim() ||
                null,
            });
          }
        }
      }
    }

    const orgIds = Array.from(
      new Set(
        Array.from(learnerByUserId.values())
          .map((l) => l.orgId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const orgById = new Map<string, { name: string | null; state: string | null }>();

    if (orgIds.length > 0) {
      const { data: orgRows, error: orgErr } = await supabaseAdmin
        .from('organizations')
        .select('id, name, state')
        .in('id', orgIds);

      if (orgErr) {
        console.warn('[PublicGallery] Organization lookup warning:', orgErr.message);
      } else {
        for (const o of orgRows || []) {
          if (o.id) {
            orgById.set(o.id, {
              name: o.name?.trim() || null,
              state: o.state?.trim() || null,
            });
          }
        }
      }
    }

    const items = activeRows.map((row: any) => {
      const learner = row.user_id ? learnerByUserId.get(row.user_id) : undefined;
      const org = learner?.orgId ? orgById.get(learner.orgId) : undefined;
      const organizationName = org?.name || learner?.fallbackOrgName || null;
      const location = learner?.state || org?.state || null;
      
      // Sanitize projects: only include display fields, not storage keys or internal URLs
      const sanitizedProject = row.projects ? {
        title: row.projects.title || null,
        description: row.projects.description || null,
      } : null;
      
      // Sanitize certificates: only include display fields, not storage keys or internal URLs
      const sanitizedCertificate = row.certificates ? {
        title: row.certificates.title || null,
        issuer: row.certificates.issuer || null,
        description: row.certificates.description || null,
      } : null;
      
      return {
        id: row.id,
        content_type: row.content_type,
        gallery_cover_image: row.gallery_cover_image,
        gallery_images: row.gallery_images,
        gallery_description: row.gallery_description,
        gallery_video_url: row.gallery_video_url,
        gallery_approved_at: row.gallery_approved_at,
        projects: sanitizedProject,
        certificates: sanitizedCertificate,
        learnerName: formatLearnerShortName(learner?.name),
        learnerInitials: getLearnerInitials(learner?.name),
        learnerAvatar: resolveAvatarUrl(learner?.profilePicture, url.origin),
        organizationName,
        location,
      };
    });

    const origin = request.headers.get('Origin');
    return new Response(JSON.stringify({ success: true, items }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...getCorsHeaders(origin),
      },
    });
  } catch (err: any) {
    console.error('[PublicGallery] Unexpected error:', err?.message || err);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to load public gallery', request);
  }
};
