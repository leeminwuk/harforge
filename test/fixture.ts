import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Compiled to dist-test/test/, so the repo root is two levels up.
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const FIXTURE = `${ROOT}test/fixtures/sample.har`;
export const fixtureText = (): string => readFileSync(FIXTURE, "utf8");

/** Every fake secret / PII value planted in sample.har. None may survive sanitization. */
export const PLANTED_SECRETS = [
  "FAKEbearerTOKEN1234567890abcdef",
  "sk-FAKEtestKEY000000000000000000",
  "FAKEsessionCOOKIE0001",
  "FAKErefreshCOOKIE0002",
  "FAKEqueryAPIKEY0003",
  "FAKEpassword123",
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "FAKEsignatureNOTreal000",
  "alice@example.test",
  "alice%40example.test",
  "bob@example.test",
  "bob.contact@example.test",
  "555-010-01",
  "4242-4242-4242-4242",
  "4242424242424242",
  "203.0.113.10",
];

export function assertNoSecrets(text: string): void {
  const leaked = PLANTED_SECRETS.filter((s) => text.includes(s));
  if (leaked.length) throw new Error(`Leaked secrets: ${leaked.join(", ")}`);
}
