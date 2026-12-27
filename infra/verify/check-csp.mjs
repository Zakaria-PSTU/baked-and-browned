// Checks that the Content-Security-Policy in the Caddyfile fits the built web app: every inline script
// is allowed by hash, no hash allows a script that is no longer there, and nothing in the page needs a
// looser policy. No dependencies.
//
// Usage: node infra/verify/check-csp.mjs <Caddyfile> <dist/.../browser/index.html>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Script types a browser never executes, so script-src does not apply to them. */
const DATA_TYPES = /\btype\s*=\s*["']?application\/(ld\+)?json\b/i;

/** Sources that would allow scripts this build did not ship. */
const LOOSE_SOURCES = ["'unsafe-inline'", "'unsafe-eval'", '*', 'http:', 'https:', 'data:'];

export const hashOf = (script) =>
  `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`;

/** The problems found, empty when the policy and the page agree. */
export function checkCsp(caddyfile, html) {
  const policies = [...caddyfile.matchAll(/^\s*header\s+Content-Security-Policy\s+"([^"]*)"/gim)];
  if (policies.length !== 1) {
    return [
      `expected one Content-Security-Policy header in the Caddyfile, found ${policies.length}`,
    ];
  }
  const scriptSrc = policies[0][1]
    .split(';')
    .map((directive) => directive.trim().split(/\s+/))
    .find(([name]) => name === 'script-src');
  if (!scriptSrc) {
    return ['the policy has no script-src directive'];
  }
  const sources = scriptSrc.slice(1);
  const problems = sources
    .filter((source) => LOOSE_SOURCES.includes(source))
    .map((source) => `script-src allows ${source}`);

  // A browser sees LF line ends whatever the file has.
  const page = html.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const needed = new Set();
  const markup = page.replace(/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>/gi, (_, open, body) => {
    if (!/\ssrc\s*=/i.test(open) && !DATA_TYPES.test(open)) {
      needed.add(hashOf(body));
    }
    return open;
  });
  for (const hash of needed) {
    if (!sources.includes(hash)) {
      problems.push(`an inline script is not allowed; script-src needs ${hash}`);
    }
  }
  for (const source of sources.filter((s) => /^'sha(256|384|512)-/.test(s))) {
    if (!needed.has(source)) {
      problems.push(`script-src allows ${source}, which no inline script of this build has`);
    }
  }
  // Hashes never cover these, so the policy would block them.
  const handler = markup.match(/<[a-z][^>]*?\s(on[a-z]+)\s*=/i);
  if (handler) {
    problems.push(`the page has an inline event handler (${handler[1]})`);
  }
  if (/(href|src|action)\s*=\s*["']\s*javascript:/i.test(markup)) {
    problems.push('the page has a javascript: URL');
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [caddyfile, index] = process.argv.slice(2);
  if (!caddyfile || !index) {
    console.error('usage: node check-csp.mjs <Caddyfile> <index.html>');
    process.exit(2);
  }
  const problems = checkCsp(readFileSync(caddyfile, 'utf8'), readFileSync(index, 'utf8'));
  problems.forEach((problem) => console.error(`CSP: ${problem}`));
  process.exit(problems.length ? 1 : 0);
}
