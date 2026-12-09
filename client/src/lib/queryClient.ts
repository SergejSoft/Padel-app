import { QueryClient, QueryFunction } from "@tanstack/react-query";

let tokenProvider: (() => Promise<string | null>) | null = null;

export function setAuthTokenProvider(provider: (() => Promise<string | null>) | null) {
  tokenProvider = provider;
}

export async function buildHeaders(hasBody = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (hasBody) headers["Content-Type"] = "application/json";

  const token = await tokenProvider?.();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * A failed API response. `message` is the server's human-readable reason
 * (`{ error }` or `{ message }`), so it can go straight into a toast; the
 * status and parsed body are kept for callers that need to branch on them.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export function isApiError(error: unknown): error is ApiError {
  // Checked by shape, not instanceof, so it holds across duplicated module
  // instances (e.g. after a Vite hot update).
  return (
    error instanceof Error &&
    error.name === "ApiError" &&
    typeof (error as Partial<ApiError>).status === "number"
  );
}

function messageFromBody(body: unknown): string | null {
  if (typeof body === "string") {
    const trimmed = body.trim();
    // An HTML error page is not a useful message.
    return trimmed && !trimmed.startsWith("<") ? trimmed : null;
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    for (const key of ["error", "message"] as const) {
      if (typeof record[key] === "string" && record[key]) return record[key] as string;
    }
  }
  return null;
}

async function throwIfResNotOk(res: Response) {
  if (res.ok) return;
  const text = await res.text();
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  const message =
    messageFromBody(body) ?? (res.statusText || `Request failed (${res.status})`);
  throw new ApiError(res.status, body, message);
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: await buildHeaders(data !== undefined),
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(queryKey[0] as string, {
      headers: await buildHeaders(),
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
