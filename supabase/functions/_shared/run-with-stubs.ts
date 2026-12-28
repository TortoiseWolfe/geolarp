/**
 * Test-only entry point: runs a function's index.ts with Resend replaced by the
 * stub the test started (#196). The Resend address is fixed in the function, so
 * the redirect has to happen at `fetch`. PayPal needs none of this: the functions
 * already read PAYPAL_API_BASE.
 *
 * Usage: deno run ... run-with-stubs.ts <file URL of index.ts> [stub address]
 *
 * The address is an argument rather than an environment variable so that nothing
 * a deployment configures can point mail somewhere else.
 */

const RESEND = 'https://api.resend.com';
const stub = Deno.args[1];
const realFetch = globalThis.fetch;

globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(RESEND)) return realFetch(input, init);
  // No stub means no mail: a test must never reach the real service.
  if (!stub) throw new Error('no Resend stub was given');
  return realFetch(url.replace(RESEND, stub), init);
};

await import(Deno.args[0]);
