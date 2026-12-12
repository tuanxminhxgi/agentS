export const SECRET_ENV_NAMES = [
  'ANTHROPIC_API_KEY',
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'META_SYSTEM_USER_TOKEN',
  'META_APP_SECRET',
  'PEXELS_API_KEY',
  'UNSPLASH_ACCESS_KEY',
] as const;

// Shorter values would blank out ordinary words in the logs.
const MIN_SECRET_LENGTH = 8;
const POSTGRES_PASSWORD = /^postgres(?:ql)?:\/\/[^:@/?#]*:([^/?#]*)@/;

export function readSecret(
  name: (typeof SECRET_ENV_NAMES)[number],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env[name];
  if (!value) {
    throw new Error(`missing environment variable ${name}`);
  }
  return value;
}

/** The password of a postgres URL, as written and percent-decoded. */
function passwordsIn(value: string): string[] {
  const password = POSTGRES_PASSWORD.exec(value)?.[1];
  if (!password) return [];
  try {
    return [password, decodeURIComponent(password)];
  } catch {
    return [password];
  }
}

export function secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = SECRET_ENV_NAMES.flatMap((name) => {
    const value = env[name] ?? '';
    return [value, ...passwordsIn(value)];
  });
  return [...new Set(values.filter((value) => value.length >= MIN_SECRET_LENGTH))];
}
