import { requireAdmin, requireProduct, requireRole, withAuth } from '../lib/auth';
import type { AuthenticatedPagesContext, PagesEnv } from '../lib/types';

// Named bindings stay finite while the object crosses existing record boundaries.
export const environmentHasOpenKeys: string extends keyof PagesEnv ? true : false = false;
export function environmentAsRecord(env: PagesEnv): Record<string, unknown> {
  return env;
}

export async function exerciseGuardContracts(context: AuthenticatedPagesContext): Promise<Response[]> {
  const handler = async () => new Response('synthetic handler');
  const directRole = requireRole('synthetic-role', handler);
  const curriedRole = requireRole(['synthetic-role'])(handler);
  const directProduct = requireProduct('synthetic-product', handler);
  const curriedProduct = requireProduct(['synthetic-product'])(handler);
  const admin = requireAdmin(handler);
  const responses: Response[] = [
    await directRole(context), await curriedRole(context),
    await directProduct(context), await curriedProduct(context), await admin(context),
  ];
  withAuth(directRole);
  withAuth(curriedRole);
  withAuth(directProduct);
  withAuth(curriedProduct);
  withAuth(admin);
  // @ts-expect-error Role names cannot be numeric.
  requireRole(42, handler);
  // @ts-expect-error Product handlers must return an HTTP response.
  requireProduct('synthetic-product', async () => 42);
  return responses;
}
