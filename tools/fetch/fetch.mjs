#!/usr/bin/env node
// Web ページを Playwright で開き、本文を Markdown で返す。CSR（JS で描くページ）も取れる。
//
// 使い方（初回だけ：cd tools/fetch && npm install && npx playwright install chromium）
//   node tools/fetch/fetch.mjs URL [URL...]            本文を標準出力に出す
//   node tools/fetch/fetch.mjs --out DIR URL [URL...]  1ページ1ファイルで DIR に保存し、一覧だけ出す
//   echo URL | node tools/fetch/fetch.mjs              URL は標準入力からも渡せる（1行1つ）
//   node tools/fetch/fetch.mjs serve                   ブラウザを1つ立てて待つ。止めるまで、他の呼び出しはこのブラウザのタブを使う
//
// オプション
//   --concurrency N  同時に開くタブの数（既定 6）
//   --timeout MS     1ページの上限（既定 30000）
//   --out DIR        ファイルに保存する
//
// エージェントを数十体並列で出すときは、先に `serve` を立てておく。各エージェントが自分のブラウザを立てずに済む。
// 1つでも取れなかったら終了コード 1。取れたページの結果は出す。

import { chromium } from 'playwright';
import TurndownService from 'turndown';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE_DIR = fileURLToPath(new URL('./.cache/', import.meta.url));
const SERVER_FILE = join(CACHE_DIR, 'server.json');
const SETTLE_MS = 5000; // DOM ができてから、通信が落ち着くまで待つ上限（CSR の描画待ち）
const BLOCKED = new Set(['image', 'font', 'media']);

const HELP = `使い方:
  node tools/fetch/fetch.mjs [--out DIR] [--concurrency N] [--timeout MS] URL [URL...]
  node tools/fetch/fetch.mjs serve`;

function parseArgs(argv) {
  const opts = { concurrency: 6, timeout: 30000, out: null, urls: [], serve: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${a} に値がない`);
      return v;
    };
    if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
    else if (a === 'serve' && i === 0) opts.serve = true;
    else if (a === '--concurrency') opts.concurrency = positiveInt(a, next());
    else if (a === '--timeout') opts.timeout = positiveInt(a, next());
    else if (a === '--out') opts.out = next();
    else if (a.startsWith('--')) fail(`知らないオプション: ${a}`);
    else opts.urls.push(a);
  }
  return opts;
}

function positiveInt(name, v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) fail(`${name} は 1 以上の整数: ${v}`);
  return n;
}

function fail(msg) {
  console.error(msg);
  console.error(HELP);
  process.exit(2);
}

async function readStdinUrls() {
  if (process.stdin.isTTY) return [];
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
}

function normalizeUrl(raw) {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  const u = new URL(withScheme); // 壊れた URL はここで投げる
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`http(s) だけ: ${raw}`);
  return u.href;
}

// serve 中のブラウザがあればつなぐ。無ければ自分で立てる。
async function getBrowser() {
  try {
    const { wsEndpoint } = JSON.parse(await readFile(SERVER_FILE, 'utf8'));
    return await chromium.connect(wsEndpoint, { timeout: 3000 });
  } catch {
    return await chromium.launch();
  }
}

async function serve() {
  await mkdir(CACHE_DIR, { recursive: true });
  const server = await chromium.launchServer();
  await writeFile(SERVER_FILE, JSON.stringify({ wsEndpoint: server.wsEndpoint(), pid: process.pid }));
  console.error(`ブラウザを立てた。他の呼び出しはこれを使う。止めるときは Ctrl+C`);
  const stop = async () => {
    await rm(SERVER_FILE, { force: true });
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'form', 'button']);

async function fetchPage(context, url, timeout) {
  const page = await context.newPage();
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    // CSR のページは DOM ができた後に描く。通信が落ち着くまで少し待つ（落ち着かないページもあるので上限つき）
    await page.waitForLoadState('networkidle', { timeout: Math.min(SETTLE_MS, timeout) }).catch(() => {});
    const status = res?.status() ?? 0;
    const data = await page.evaluate(() => {
      for (const a of document.querySelectorAll('a[href]')) a.setAttribute('href', a.href);
      for (const img of document.querySelectorAll('img[src]')) img.setAttribute('src', img.src);
      const candidates = [...document.querySelectorAll('main, article, [role="main"]')];
      const best = candidates.sort((x, y) => y.innerText.length - x.innerText.length)[0];
      const root = (best && best.innerText.trim().length > 200 ? best : document.body).cloneNode(true);
      // 本文以外を落とす（main / article の中に残っていることがある）
      for (const el of root.querySelectorAll('nav, footer, aside, [role="navigation"], [aria-hidden="true"]')) el.remove();
      const desc = document.querySelector('meta[name="description"], meta[property="og:description"]');
      return { title: document.title.trim(), description: desc?.content?.trim() ?? '', html: root.innerHTML, finalUrl: location.href };
    });
    const markdown = turndown.turndown(data.html).replace(/\n{3,}/g, '\n\n').trim();
    if (status >= 400) throw new Error(`HTTP ${status}`);
    if (!markdown) throw new Error('本文が空（ボット対策やログインが要るページかもしれない）');
    return { ok: true, url, status, ...data, markdown };
  } finally {
    await page.close().catch(() => {});
  }
}

function render(r) {
  const head = [`# ${r.title || r.finalUrl}`, '', `URL: ${r.finalUrl}`];
  if (r.finalUrl !== r.url) head.push(`元の URL: ${r.url}`);
  if (r.description) head.push(`説明: ${r.description}`);
  return `${head.join('\n')}\n\n${r.markdown}\n`;
}

// 同じ URL は同じ名前になり、別々の呼び出しが同じ DIR に書いてもぶつからない
function fileNameFor(url) {
  const u = new URL(url);
  const slug = `${u.hostname}${u.pathname}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80);
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 8);
  return `${slug || 'page'}-${hash}.md`;
}

// 順番は入力どおりに保ったまま、同時に N 個だけ回す
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.serve) return serve();

  const rawUrls = [...opts.urls, ...(await readStdinUrls())];
  if (rawUrls.length === 0) fail('URL がない');

  const browser = await getBrowser();
  const context = await browser.newContext();
  await context.route('**/*', (route) =>
    BLOCKED.has(route.request().resourceType()) ? route.abort() : route.continue(),
  );

  if (opts.out) await mkdir(opts.out, { recursive: true });
  let failed = 0;

  const results = await mapLimit(rawUrls, opts.concurrency, async (raw, i) => {
    let url = raw;
    try {
      url = normalizeUrl(raw);
      const r = await fetchPage(context, url, opts.timeout);
      if (opts.out) {
        const file = join(opts.out, fileNameFor(url));
        await writeFile(file, render(r));
        console.log(`OK\t${url}\t${file}`);
      }
      return r;
    } catch (e) {
      failed++;
      const msg = (e?.message ?? String(e)).split('\n')[0];
      if (opts.out) console.log(`NG\t${url}\t${msg}`);
      return { ok: false, url, error: msg };
    }
  });

  if (!opts.out) {
    const blocks = results.map((r) => (r.ok ? render(r) : `# 取得できなかった\n\nURL: ${r.url}\n理由: ${r.error}\n`));
    process.stdout.write(blocks.join('\n---\n\n'));
  }

  await context.close();
  await browser.close(); // serve につないでいたときは接続を切るだけで、serve 側のブラウザは残る
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
