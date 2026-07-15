export interface PublicUser {
  id: number;
  email: string;
  createdAt: string;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function asUserOrThrow(res: Response): Promise<PublicUser> {
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `request failed (${res.status})`);
  }
  return (await res.json()) as PublicUser;
}

export async function register(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/register", { email, password }));
}

export async function login(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/login", { email, password }));
}

export async function logout(): Promise<void> {
  await post("/api/logout", {});
}

export async function me(): Promise<PublicUser | null> {
  const res = await fetch("/api/me", { credentials: "include" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return (await res.json()) as PublicUser;
}
