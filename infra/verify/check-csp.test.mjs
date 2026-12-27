// node --test infra/verify/check-csp.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkCsp, hashOf } from './check-csp.mjs';

const BOOT = 'document.body.dataset.ready = 1;';

const caddyfile = (scriptSrc) =>
  `handle {\n\theader Content-Security-Policy "default-src 'self'; script-src ${scriptSrc}; object-src 'none'"\n}\n`;
const page = (extra = '') =>
  `<!doctype html><body><script src="main-AAAAAAAA.js" type="module"></script><script>${BOOT}</script>${extra}</body>`;
const good = caddyfile(`'self' ${hashOf(BOOT)}`);

const failsWith = (problems, pattern) => assert.match(problems.join('\n'), pattern);

test('a policy that matches the page passes, with LF or CRLF line ends', () => {
  assert.deepEqual(checkCsp(good, page()), []);
  const multiline = 'a();\nb();';
  const policy = caddyfile(`'self' ${hashOf(multiline)}`);
  assert.deepEqual(checkCsp(policy, '<script>a();\r\nb();</script>'), []);
});

test('a wrong or missing hash fails', () => {
  failsWith(checkCsp(caddyfile(`'self' ${hashOf('other')}`), page()), /not allowed/);
  failsWith(checkCsp(caddyfile(`'self'`), page()), /not allowed/);
});

test('an inline script with attributes or several lines is not overlooked', () => {
  failsWith(checkCsp(good, page('<script type="module">\nnewStep();\n</script>')), /not allowed/);
});

test('a hash left over from an older build fails', () => {
  failsWith(
    checkCsp(caddyfile(`'self' ${hashOf(BOOT)} ${hashOf('old')}`), page()),
    /no inline script/,
  );
});

test('loose script sources fail', () => {
  for (const source of ["'unsafe-inline'", "'unsafe-eval'", 'https:', '*']) {
    failsWith(checkCsp(caddyfile(`'self' ${hashOf(BOOT)} ${source}`), page()), /script-src allows/);
  }
});

test('inline event handlers and javascript: URLs fail', () => {
  failsWith(
    checkCsp(good, page(`<link rel="stylesheet" href="s.css" onload="this.media='all'">`)),
    /event handler/,
  );
  failsWith(checkCsp(good, page('<a href="javascript:void(0)">x</a>')), /javascript: URL/);
});

test('data blocks and comments are not scripts', () => {
  const extra =
    '<script type="application/ld+json">{"@type":"Bakery"}</script><!-- <script>x()</script> -->';
  assert.deepEqual(checkCsp(good, page(extra)), []);
});

test('no policy, two policies or no script-src fails', () => {
  failsWith(checkCsp('file_server', page()), /found 0/);
  failsWith(checkCsp(good + good, page()), /found 2/);
  failsWith(
    checkCsp('header Content-Security-Policy "default-src \'self\'"', page()),
    /no script-src/,
  );
});

test("the repository's policy has no loose script source", () => {
  const real = readFileSync(new URL('../proxy/Caddyfile', import.meta.url), 'utf8');
  failsWith(checkCsp(real, '<p></p>'), /no inline script/);
  assert.doesNotMatch(
    checkCsp(real, '<p></p>').join('\n'),
    /script-src allows '?(unsafe|\*|https)/,
  );
});
