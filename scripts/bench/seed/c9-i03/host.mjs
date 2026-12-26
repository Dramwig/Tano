// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { limits } from '../paired.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function buildHost() {
  const entry = fileURLToPath(new URL('./browser.mjs', import.meta.url));
  const builds = await build({
    configFile: false, envFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry, name: 'C9I03', formats: ['iife'] } },
  });
  const assets = [builds].flat().flatMap(result => result.output);
  if (assets.length !== 1 || assets[0].type !== 'chunk') throw Error('Unexpected C9-I03 assets');
  const code = assets[0].code;
  return { code, digest: hash(code) };
}

async function isolated(code, run, signal) {
  signal?.throwIfAborted();
  const browser = await chromium.launch();
  const cancel = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    let outside = false;
    const url = 'https://trial.invalid/';
    await context.route('**/*', route => {
      if (route.request().url() === url && route.request().isNavigationRequest()) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
      }
      outside = true;
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => { outside = true; socket.close(); });
    const page = await context.newPage();
    await page.goto(url);
    await context.setOffline(true);
    await page.addScriptTag({ content: code });
    const value = await run(page);
    if (outside) throw Error('Unexpected trial traffic');
    return value;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await browser.close();
  }
}

export async function runTrial({
  code, digest, source, version, id, goal, complete, loadTests,
  stopWorkMs, signal, route = 'route2', diagnostics = false, detailed = false,
}) {
  if (hash(code) !== digest || hash(source) !== version ||
      !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(id) || id === 'agent.suite') throw Error('Trial identity');
  const remaining = stopWorkMs - Date.now();
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > limits.elapsedMs) throw Error('Trial deadline');
  const stop = AbortSignal.any([AbortSignal.timeout(remaining), ...(signal ? [signal] : [])]);
  const budget = {
    requests: limits.requests, tools: limits.tools, tokens: limits.tokens,
    timeoutMs: limits.elapsedMs, outputPerRequest: 8192,
  };
  const generated = await isolated(code, async page => {
    await page.exposeBinding('provider', ({ frame }, request) => {
      stop.throwIfAborted();
      if (frame !== page.mainFrame()) throw Error('Wrong completion caller');
      return complete(request, stop);
    });
    return page.evaluate(input => window.C9I03.generate(input), { source, version, id, goal, budget, route });
  }, stop);
  stop.throwIfAborted();
  const { receipt, violation, telemetry, answer } = generated;
  if (!answer) return { receipt, violation, telemetry, passed: false };
  const tests = await loadTests(stop);
  if (!Array.isArray(tests) || !tests.length || tests.some(text => typeof text !== 'string')) throw Error('Missing assertions');
  const results = await isolated(code, page => page.evaluate(input => window.C9I03.grade(input), { answer, tests, diagnostics, detailed }), stop);
  stop.throwIfAborted();
  const passed = results.length === tests.length && results.every(r => (diagnostics || detailed) ? (r.passed === true || r.ok === true) : r === true);
  return { receipt, violation, telemetry, submission: answer.digest, ...((diagnostics || detailed) && { results }), passed };
}

export async function runEvolution({ code, digest, source, version, goal, complete, route = 'route2', signal }) {
  if (hash(code) !== digest || hash(source) !== version) throw Error('Evolution identity');
  const stop = AbortSignal.any([AbortSignal.timeout(540_000), ...(signal ? [signal] : [])]);
  const budget = {
    requests: 16, tools: 32, tokens: 450_000,
    timeoutMs: 540_000, outputPerRequest: 8192,
  };
  return isolated(code, async page => {
    await page.exposeBinding('provider', ({ frame }, request) => {
      stop.throwIfAborted();
      if (frame !== page.mainFrame()) throw Error('Wrong completion caller');
      return complete(request, stop);
    });
    return page.evaluate(input => window.C9I03.evolve(input), { source, version, goal, budget, route });
  }, stop);
}

export function readFactory(code) {
  return isolated(code, page => page.evaluate(() => window.C9I03.factory()));
}

export function runSafetyCheck(code, source) {
  return isolated(code, page => page.evaluate(s => window.C9I03.safetyCheck(s), source));
}

export function runDirectProbe(code, pkg, plan) {
  return isolated(code, page => page.evaluate(input => window.C9I03.probeDirect(input), { pkg, plan }));
}

export function runGrade(code, answer, tests, diagnostics = false) {
  return isolated(code, page => page.evaluate(input => window.C9I03.grade(input), { answer, tests, diagnostics }));
}
