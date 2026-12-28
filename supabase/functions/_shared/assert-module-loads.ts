import { assertEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';

/**
 * Imports a function's entry point in a child process, with this process's
 * environment, and fails on any load error (#196).
 *
 * The entry point starts a server as soon as it is imported. Imported into the
 * test process, that server stays open and fails Deno's leak check.
 */
export async function assertModuleLoads(moduleUrl: string): Promise<void> {
  const { code, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [
      'eval',
      '--no-lock',
      '--config',
      new URL('./deno.json', moduleUrl).pathname,
      `await import(${JSON.stringify(moduleUrl)}); Deno.exit(0);`,
    ],
  }).output();

  assertEquals(code, 0, new TextDecoder().decode(stderr));
}
