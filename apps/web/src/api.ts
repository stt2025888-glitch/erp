import { useQuery } from '@tanstack/react-query';
import { can, type ApiError, type Me, type Permission } from '@erp/shared';

export type Row = Record<string, any>;

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiError,
  ) {
    super(error.code);
  }
}

export async function api<T = Row>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, { code: 'network' });
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiFailure(res.status, { code: 'server' }); // 例如网关返回的 HTML 错误页
  }
  if (!res.ok) throw new ApiFailure(res.status, (data as ApiError | null)?.code ? (data as ApiError) : { code: 'server' });
  return data as T;
}

/** 直接上传一个文件,不包成 JSON */
export async function upload(path: string, blob: Blob) {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
  } catch {
    throw new ApiFailure(0, { code: 'network' });
  }
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  throw new ApiFailure(res.status, body?.code ? body : { code: res.status === 413 ? 'tooLarge' : 'server' });
}

/** crypto.randomUUID 只在 HTTPS 下可用,内网 HTTP 部署也要能用,所以自己生成 */
export function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/auth/me') });

export function useCan() {
  const { data } = useMe();
  return (permission: Permission) => can(data?.permissions ?? [], permission);
}

export interface Option {
  id: string;
  code: string;
  name?: string;
  nameZh?: string;
  nameEn?: string;
  active: boolean;
  type?: string;
  departmentId?: string | null;
  /** 用户能不能当客户的负责人 */
  canOwnCustomers?: boolean;
  /** 角色带有敏感权限,只有老板能分配 */
  restricted?: boolean;
}
export type LookupName = 'currencies' | 'units' | 'ports' | 'paymentTerms' | 'warehouses' | 'departments' | 'users' | 'roles' | 'defectTypes' | 'productCategories' | 'workCenters';
export const useLookups = () =>
  useQuery({
    queryKey: ['lookups'],
    queryFn: () => api<Record<LookupName, Option[]>>('GET', '/lookups'),
    staleTime: 60_000,
  });
