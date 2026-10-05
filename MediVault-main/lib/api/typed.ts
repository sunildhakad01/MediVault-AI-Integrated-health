import type { paths } from '@medivault/contracts/api';
import apiClient from '../../utils/api';

// Typed access to the API, checked against packages/contracts (generated from the route
// registry). Paths are written as the browser calls them: "/v1/…" (apiClient adds "/api").

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Strip<P> = P extends `/api${infer R}` ? R : never;

/** API paths (without "/api") that support `M`. */
export type PathFor<M extends Method> = {
  [P in keyof paths & string]: M extends keyof paths[P] ? Strip<P> : never;
}[keyof paths & string];

type Op<P extends string, M extends Method> = `/api${P}` extends keyof paths
  ? M extends keyof paths[`/api${P}`]
    ? paths[`/api${P}`][M]
    : never
  : never;

type Field<O, K extends string> = O extends Record<K, infer T> ? T : never;
type Opt<K extends string, T> = [T] extends [never] ? { [_ in K]?: never } : { [_ in K]: T };

export type Input<P extends string, M extends Method> = Opt<'path', Field<Op<P, M>, 'path'>> & {
  query?: Field<Op<P, M>, 'query'> extends never ? never : Partial<Field<Op<P, M>, 'query'>>;
} & (M extends 'get' | 'delete' ? unknown : Opt<'body', Field<Op<P, M>, 'body'>>);

export type Output<P extends string, M extends Method> = Field<Op<P, M>, 'response'>;

/** Read timeout (brief §6 Phase 8.3): a slow read fails and can be retried. */
export const READ_TIMEOUT_MS = 10_000;

/** Fills "{name}" segments; every value is URL-encoded. */
export function fillPath(path: string, params: Record<string, string | number> | undefined): string {
  return path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params?.[name];
    if (v === undefined || v === '') throw new Error(`Missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(String(v));
  });
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** e.g. Idempotency-Key for a write. */
  headers?: Record<string, string>;
}

type Loose = { path?: Record<string, string | number>; query?: object; body?: unknown };

export async function apiGet<P extends PathFor<'get'>>(
  path: P,
  input?: Input<P, 'get'>,
  opts: RequestOptions = {},
): Promise<Output<P, 'get'>> {
  const i = (input ?? {}) as Loose;
  const res = await apiClient.get(fillPath(path, i.path), {
    params: i.query,
    signal: opts.signal,
    headers: opts.headers,
    timeout: READ_TIMEOUT_MS,
  });
  return res.data as Output<P, 'get'>;
}

export async function apiSend<M extends Exclude<Method, 'get'>, P extends PathFor<M>>(
  method: M,
  path: P,
  input: Input<P, M>,
  opts: RequestOptions = {},
): Promise<Output<P, M>> {
  const i = input as Loose;
  const res = await apiClient.request({
    method,
    url: fillPath(path, i.path),
    params: i.query,
    data: i.body,
    signal: opts.signal,
    headers: opts.headers,
  });
  return res.data as Output<P, M>;
}
