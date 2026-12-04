#!/usr/bin/env node
// Pulls releases and download counts from GitHub and updates data/.
//   GITHUB_TOKEN=... node scripts/update-data.mjs
// Writes data/releases.json, data/prereleases.json (for /beta/), data/stats.json,
// and adds today's rows to data/downloads.csv (running it twice in a day replaces
// today's rows). With CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID set it also adds the
// last few days' referrer counts to data/referrers.csv. Pre-releases never count as the latest release or in the stats.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const REPO = process.env.SOURCE_REPO || "seatofthepants-net/payrollrti";
const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "payrollrti-site" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function allReleases() {
  const out = [];
  for (let page = 1; page < 50; page++) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
    const batch = await res.json();
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

const raw = await allReleases();
const newestFirst = (a, b) => b.published_at.localeCompare(a.published_at);
const published = raw.filter((r) => !r.draft && !r.prerelease).sort(newestFirst);
const prereleased = raw.filter((r) => !r.draft && r.prerelease).sort(newestFirst);

const shape = (r) => {
  const dmgs = r.assets.filter((a) => a.name.toLowerCase().endsWith(".dmg"));
  const main = dmgs[0];
  return {
    tag: r.tag_name,
    version: r.tag_name.replace(/^v/i, ""),
    name: r.name || r.tag_name,
    published_at: r.published_at,
    html_url: r.html_url,
    body: r.body || "",
    dmg: main ? { name: main.name, url: main.browser_download_url, size: main.size } : null,
    downloads: dmgs.reduce((n, a) => n + a.download_count, 0),
  };
};
const releases = published.map(shape);
const prereleases = prereleased.map(shape);

const byVersion = Object.fromEntries(releases.map((r) => [r.version, r.downloads]));
const total = releases.reduce((n, r) => n + r.downloads, 0);
const now = new Date().toISOString();
const today = now.slice(0, 10);

// Only bump updatedAt when the numbers changed, so a quiet day makes no commit.
let prev = {};
try { prev = JSON.parse(readFileSync(join(DATA, "stats.json"), "utf8")); } catch {}
const changed = prev.total !== total || JSON.stringify(prev.byVersion) !== JSON.stringify(byVersion);
const stats = { total, byVersion, updatedAt: changed || !prev.updatedAt ? now : prev.updatedAt };

writeFileSync(join(DATA, "releases.json"), JSON.stringify(releases.map(({ downloads, ...r }) => r), null, 2) + "\n");
writeFileSync(join(DATA, "prereleases.json"), JSON.stringify(prereleases.map(({ downloads, ...r }) => r), null, 2) + "\n");
writeFileSync(join(DATA, "stats.json"), JSON.stringify(stats, null, 2) + "\n");

const csvPath = join(DATA, "downloads.csv");
const lines = readFileSync(csvPath, "utf8").trim().split("\n");
const header = lines[0] || "date,version,count";
const kept = lines.slice(1).filter((l) => l && !l.startsWith(`${today},`));
const todayRows = releases.map((r) => `${today},${r.version},${r.downloads}`);
writeFileSync(csvPath, [header, ...kept, ...todayRows].join("\n") + "\n");

console.log(`${releases.length} releases, ${prereleases.length} pre-releases, ${total} downloads, latest ${releases[0]?.version ?? "none"}, beta ${prereleases[0]?.version ?? "none"}`);

// ---------- referrers ----------
// Adds each finished day's counts from Workers Analytics Engine to data/referrers.csv, where
// functions/_middleware.js has been writing them. Analytics Engine only keeps data for a while,
// so this CSV is the lasting record. Needs a Cloudflare token with Account Analytics: Read;
// without one, or if the query fails, it says so and leaves the file alone.
const cfToken = process.env.CLOUDFLARE_ANALYTICS_TOKEN || process.env.CLOUDFLARE_API_TOKEN;
const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
const DATASET = "payrollrti_referrers";
const DAYS_BACK = 8;

async function referrerRows() {
  const sql = `SELECT formatDateTime(timestamp, '%Y-%m-%d', 'Etc/UTC') AS day, blob1 AS source, blob2 AS page, SUM(_sample_interval) AS visits
FROM ${DATASET} WHERE timestamp > NOW() - INTERVAL '${DAYS_BACK + 2}' DAY GROUP BY day, source, page ORDER BY day, visits DESC FORMAT JSON`;
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfAccount}/analytics_engine/sql`, { method: "POST", headers: { Authorization: `Bearer ${cfToken}` }, body: sql });
  if (!res.ok) throw new Error(`Analytics Engine ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).data || [];
}

if (!cfToken || !cfAccount) {
  console.log("Referrers: skipped (no Cloudflare token or account id)");
} else {
  try {
    // Whole days only: not today, which is still running, and not the day the query window cuts in half.
    const dayAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
    const wanted = new Set(Array.from({ length: DAYS_BACK }, (_, i) => dayAgo(i + 1)));
    const clean = (s) => String(s ?? "").replace(/[,\r\n]/g, " ").trim();
    const fresh = (await referrerRows())
      .filter((r) => wanted.has(r.day) && r.source && r.page)
      .map((r) => `${r.day},${clean(r.source)},${clean(r.page)},${Math.round(Number(r.visits) || 0)}`);
    const refPath = join(DATA, "referrers.csv");
    let refLines = [];
    try { refLines = readFileSync(refPath, "utf8").trim().split("\n"); } catch {}
    const refHeader = refLines[0] || "date,source,page,visits";
    // Days in the window are replaced with what Analytics Engine says now; older days are kept as they are.
    const older = refLines.slice(1).filter((l) => l && !wanted.has(l.split(",")[0]));
    writeFileSync(refPath, [refHeader, ...older, ...fresh].join("\n") + "\n");
    console.log(`Referrers: ${fresh.length} rows for the last ${DAYS_BACK} days`);
  } catch (err) {
    console.log(`Referrers: not updated (${err.message})`);
  }
}
