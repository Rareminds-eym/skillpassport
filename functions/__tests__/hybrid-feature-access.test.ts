import { resolveAdmissionsScope } from '../lib/admissions-scope';
// @vitest-environment node
import { describe, expect, it } from 'vitest';

const HYBRID = 'a0000000-0000-4000-8000-000000000040';
function database(options: { type?: string; status?: string; features?: string[]; rows?: any[]; errorTable?: string; catalog?: any[]; memberships?: any[] } = {}) {
  const type = options.type || 'college';
  const rows = (options.rows || [{ id: 'sub-new', organization_id: 'org-1', is_organization_subscription: true,
    plan_code: 'hybrid', status: options.status || 'active', features: options.features || [],
    subscription_start_date: '2026-01-01', synced_at: '2026-09-01' }]).map(row => ({
      user_id: 'owner', plan_id: HYBRID, subscription_end_date: '2099-01-01', ...row,
    }));
  const tables: Record<string, any[]> = {
    users: [{ id: 'member-admin', metadata: {} }, { id: 'owner', metadata: {} }],
    plans_cache: [{ id: HYBRID, name: 'Hybrid', plan_code: 'hybrid', business_type: 'b2b', is_active: true, applicable_entities: [type] }],
    organizations: [{ id: 'org-1', organization_type: type, admin_id: 'owner' }],
    organization_members: options.memberships || [{ user_id: 'member-admin', organization_id: 'org-1', status: 'active' }],
    subscription_cache: rows,
    feature_keys_cache: options.catalog || ['circulars', 'departments', 'user_management', 'library_assets', 'courses', 'finance', 'library', 'exam_management'].map(key => ({
      key, role: `${type}_admin`, product_code: 'skillpassport', is_active: true,
    })),
  };
  return { from(table: string) {
    let predicates: ((r: any) => boolean)[] = []; let orders: any[] = []; let maximum = Infinity;
    const result = () => {
      let data = (tables[table] || []).filter(r => predicates.every(p => p(r)));
      data.sort((a, b) => {
        for (const [key, opts] of orders) {
          if (a[key] === b[key]) continue;
          if (a[key] == null) return opts.nullsFirst ? -1 : 1;
          if (b[key] == null) return opts.nullsFirst ? 1 : -1;
          return String(a[key]).localeCompare(String(b[key])) * (opts.ascending ? 1 : -1);
        }
        return 0;
      });
      return { data: data.slice(0, maximum), error: table === options.errorTable ? { message: 'database unavailable' } : null };
    };
    const q: any = {
      select: () => q,
      eq: (key: string, value: any) => { predicates.push(r => r[key] === value); return q; },
      neq: (key: string, value: any) => { predicates.push(r => r[key] !== value); return q; },
      in: (key: string, values: any[]) => { predicates.push(r => values.includes(r[key])); return q; },
      or: () => { predicates.push(r => !r.subscription_start_date || new Date(r.subscription_start_date) <= new Date()); return q; },
      order: (key: string, opts: any) => { orders.push([key, opts]); return q; },
      limit: (n: number) => { maximum = n; return q; },
      maybeSingle: async () => { const r = result(); return { ...r, data: r.data[0] || null }; },
      then: (resolve: any, reject: any) => Promise.resolve(result()).then(resolve, reject),
    };
    return q;
  } } as any;
}

const request = (path: string, action: string, extra = {}) => new Request(`https://example.test/api/${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }),
});
const admin = { sub: 'member-admin', roles: ['college_admin'], org_id: 'org-1' };

describe('admissions scope and grants', () => {
  it('uses the verified member tenant rather than contact email', async () => {
    expect(await resolveAdmissionsScope(database(), { id: 'member-admin', roles: ['college_admin'], org_id: 'org-1' })).toEqual({ type: 'college', organizationId: 'org-1' });
  });
  it('rejects another tenant and an unauthorised role', async () => {
    await expect(resolveAdmissionsScope(database(), { id: 'member-admin', roles: ['college_admin'], org_id: 'org-1' }, 'other')).rejects.toThrow('access denied');
    await expect(resolveAdmissionsScope(database(), { id: 'learner', roles: ['learner'], org_id: 'org-1' })).rejects.toThrow('enrollment');
  });
});
