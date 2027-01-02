import { MaintenanceBanner } from '@/app/components/MaintenanceBanner';
import { MaintenancePage } from '@/pages/MaintenancePage';
import { useMaintenanceStore } from '@/shared/model/maintenanceStore';
import { Loader2 } from 'lucide-react';
import React from 'react';

export const MaintenanceGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // hasBypassAccess reflects the server's check of the stored code; the store
  // discards a code the server rejects (for example after revocation).
  const { isMaintenanceMode, hasBypassAccess, maintenanceLoading } = useMaintenanceStore();

  if (maintenanceLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <Loader2 className="h-10 w-10 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!isMaintenanceMode) {
    return <>{children}</>;
  }

  // === Maintenance Mode is ON ===
  // Only bypass code grants access

  if (hasBypassAccess) {
    return (
      <>
        <MaintenanceBanner />
        <div className="pt-10">{children}</div>
      </>
    );
  }

  return <MaintenancePage />;
};