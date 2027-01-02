import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiPost } from '@/shared/api/apiClient';

interface CertificateAvailability {
  everyCourse: boolean;
  courseIds: string[];
}

/**
 * Tells whether the logged-in learner can get a certificate for a course.
 * Answers false until the server has confirmed it, so a button is never shown that cannot work.
 */
export function useCertificateAvailability(userId: string | undefined): (courseId: string) => boolean {
  const { data } = useQuery({
    queryKey: ['certificate-availability', userId],
    queryFn: async () =>
      (await apiPost<{ data: CertificateAvailability }>('/course/actions', { action: 'get-certificate-availability' })).data,
    enabled: Boolean(userId),
    refetchOnMount: true, // an admin may have changed the rules since the last page
  });
  return useCallback(
    (courseId: string) => Boolean(data && (data.everyCourse || data.courseIds.includes(courseId))),
    [data],
  );
}
