/**
 * Runs a real Edge Function for a test (#196): the function's own index.ts in a
 * child process, a stub for the outside service, and, for the webhooks, rows in
 * the local Supabase stack the checks bring up. Nothing here talks to a provider.
 */

// std's serve() listens here and the functions pass it no port.
const PORT = 8000;
const BASE = `http://127.0.0.1:${PORT}`;

/** Call from a test with its own `import.meta.url`. */
export async function withFunction(
  testUrl: string,
  env: Record<string, string>,
  run: (url: string) => Promise<void>,
  resendStub?: string
): Promise<void> {
  if (await answers()) {
    throw new Error(`port ${PORT} is already taken; the test would call that`);
  }

  const child = new Deno.Command(Deno.execPath(), {
    args: [
      'run',
      '--no-lock',
      '--config',
      new URL('./deno.json', testUrl).pathname,
      '--allow-net',
      '--allow-env',
      '--allow-read',
      new URL('./run-with-stubs.ts', import.meta.url).pathname,
      new URL('./index.ts', testUrl).href,
      ...(resendStub ? [resendStub] : []),
    ],
    env,
    stdout: 'null',
    stderr: 'inherit',
  }).spawn();

  let exited = false;
  const status = child.status.then((s) => {
    exited = true;
    return s;
  });

  try {
    const deadline = Date.now() + 60_000;
    while (!(await answers())) {
      if (exited) throw new Error('the function exited before it listened');
      if (Date.now() > deadline) throw new Error('the function never listened');
      await new Promise((r) => setTimeout(r, 100));
    }
    await run(BASE);
  } finally {
    if (!exited) child.kill();
    await status;
  }
}

async function answers(): Promise<boolean> {
  try {
    const res = await fetch(BASE, { method: 'OPTIONS' });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

export interface Recorded {
  path: string;
  headers: Headers;
  body: string;
}

/** A stand-in for an outside service that records what it was sent. */
export async function withStub(
  reply: (path: string) => { status?: number; body: unknown },
  run: (url: string, calls: Recorded[]) => Promise<void>
): Promise<void> {
  const calls: Recorded[] = [];
  const server = Deno.serve(
    { port: 0, hostname: '127.0.0.1', onListen: () => {} },
    async (req: Request) => {
      const path = new URL(req.url).pathname;
      calls.push({ path, headers: req.headers, body: await req.text() });
      const { status = 200, body } = reply(path);
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  );
  try {
    await run(`http://127.0.0.1:${server.addr.port}`, calls);
  } finally {
    await server.shutdown();
  }
}

/**
 * The local stack's address and service key. Refuses anything that is not this
 * machine, because these tests write rows. A missing stack is a failure, not a
 * skip.
 */
export function localStack(): { url: string; key: string } {
  const url = Deno.env.get('NEXT_PUBLIC_SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) {
    throw new Error(
      'these tests need the local Supabase stack: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY'
    );
  }
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
    throw new Error(`refusing to write test rows to ${new URL(url).hostname}`);
  }
  return { url, key };
}

async function api(path: string, init: RequestInit = {}) {
  const { url, key } = localStack();
  const res = await fetch(`${url}${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`${path}: ${res.status} ${JSON.stringify(body)}`);
  }
  return body;
}

export type Row = Record<string, any>;

export async function insertRow(table: string, row: Row): Promise<Row> {
  const [inserted] = await api(`/rest/v1/${table}`, {
    method: 'POST',
    body: JSON.stringify(row),
  });
  return inserted;
}

export function rows(table: string, column: string, value: string) {
  return api(
    `/rest/v1/${table}?${column}=eq.${encodeURIComponent(value)}&select=*`
  ) as Promise<Row[]>;
}

/** A user of its own per test, so one-live-subscription-per-user never bites. */
export async function createUser(): Promise<{ id: string; email: string }> {
  const email = `fn-${crypto.randomUUID()}@example.com`;
  const user = await api('/auth/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: crypto.randomUUID(),
      email_confirm: true,
    }),
  });
  return { id: user.id, email };
}

export async function createIntent(amount = 2500): Promise<Row> {
  const user = await createUser();
  return insertRow('payment_intents', {
    template_user_id: user.id,
    amount,
    currency: 'usd',
    type: 'one_time',
    customer_email: user.email,
  });
}
