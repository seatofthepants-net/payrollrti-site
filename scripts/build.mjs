#!/usr/bin/env node
// Builds the static site into dist/ from src/ and data/. No dependencies.
//   node scripts/build.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const DATA = join(ROOT, "data");
const DIST = join(ROOT, "dist");

const SITE = "https://payrollrti.uk";
const REPO = "https://github.com/seatofthepants-net/payrollrti";
const LATEST_FALLBACK = `${REPO}/releases/latest`;
const HMRC_HELP = "https://www.gov.uk/government/publications/basic-paye-tools-service-availability-and-issues/basic-paye-service-availability-and-issues";
const HMRC_BPT = "https://www.gov.uk/basic-paye-tools";
const SOTP = "https://seatofthepants.net";
// Apple closed the Support Community on 20 November 2026 and redirects every thread to
// support.apple.com. These are the Internet Archive's copies from 14 November 2026; each
// page of the thread is its own snapshot, and the replies keep their anchors.
const APPLE_THREAD = "https://web.archive.org/web/20261114024433/https://discussions.apple.com/thread/256362758";
const APPLE_REPLY_USER = "https://web.archive.org/web/20261114024447/https://discussions.apple.com/thread/256362758?page=2#262184279022";
const APPLE_REPLY_STARTER = "https://web.archive.org/web/20261114024438/https://discussions.apple.com/thread/256362758?page=3#262184218022";
const ANGUS_POST = "https://angusforrest.com/posts/reverse-engineering-hmrc-basic-paye-tools";

// Guide pages, linked from the home page, the footer and llms.txt. The pages themselves are under "guides" below.
// Each entry: address, link text, the day its content last changed, the day it was first published.
// Change the third value by hand when you change what a guide says; it shows on the page and in the sitemap.
const GUIDE_LINKS = [
  ["/basic-paye-tools-not-opening-on-mac/", "Basic PAYE Tools not opening on a Mac", "2026-12-08", "2026-11-28"],
  ["/basic-paye-tools-macos-27-golden-gate/", "Run Basic PAYE Tools on macOS 27 Golden Gate", "2026-12-08", "2026-12-08"],
  ["/rti-runserver-46729/", "HMRC’s Terminal commands explained", "2026-11-28", "2026-11-28"],
  ["/rti-software-for-mac/", "Free RTI payroll software for a Mac", "2026-11-28", "2026-11-28"],
];

const readJSON = (f) => JSON.parse(readFileSync(join(DATA, f), "utf8"));
const releases = readJSON("releases.json");
const prereleases = readJSON("prereleases.json");
const stats = readJSON("stats.json");
const faq = readJSON("faq.json");
const csv = readFileSync(join(DATA, "downloads.csv"), "utf8");

const latest = releases[0] || null;
const version = latest?.version || null;
const downloadUrl = latest?.dmg?.url || LATEST_FALLBACK;
const releaseUrl = latest?.html_url || LATEST_FALLBACK;
const today = new Date().toISOString().slice(0, 10);
// The day of the last commit that changed these paths, so the sitemap only moves when the page does.
// Needs full history (the deploy checks out with fetch-depth: 0); outside git it falls back to today.
function lastCommitDay(paths) {
  try {
    return execFileSync("git", ["log", "-1", "--format=%cs", "--", ...paths], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || today;
  } catch {
    return today;
  }
}
const latestDay = (latest?.published_at || new Date().toISOString()).slice(0, 10);
const homeChanged = [lastCommitDay(["scripts/build.mjs", "data/faq.json", "src"]), latestDay].sort().at(-1);

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stripTags = (s) => s.replace(/<[^>]+>/g, "");
const fmt = (n) => n.toLocaleString("en-GB");
const longDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });

function friendlyCount(n) {
  if (!n || n < 100) return null;
  const step = n >= 1000 ? 100 : 10;
  return `over ${fmt(Math.floor(n / step) * step)}`;
}
const countText = friendlyCount(stats.total);

function inline(md) {
  let s = esc(md);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,;:)])/g, '$1<a href="$2">$2</a>');
  return s;
}
// GitHub's "Full changelog" line links to the commit diff, which means nothing to someone running payroll.
const withoutDiffLinks = (md) => String(md || "").split("\n").filter((line) => !/\/compare\/[^\s)]*\.\.\./.test(line)).join("\n");
// Small Markdown subset for GitHub release notes: headings, lists, paragraphs, links, bold, code.
function markdown(md) {
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<ul>${list.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`); list = null; } };
  for (const raw of String(md || "").replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const h = line.match(/^#{1,6}\s+(.*)$/);
    const li = line.match(/^\s*[-*+]\s+(.*)$/);
    if (!line.trim()) { flushPara(); flushList(); }
    else if (h) { flushPara(); flushList(); out.push(`<h3>${inline(h[1])}</h3>`); }
    else if (li) { flushPara(); (list ||= []).push(li[1]); }
    else { flushList(); para.push(line.trim()); }
  }
  flushPara(); flushList();
  return out.join("\n");
}

// ---------- assets ----------
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
// styles.css pulls in tokens.css and base.css with @import; inline them so the page loads one hashed file.
const inlineImports = (file) => readFileSync(file, "utf8").replace(/@import url\("\.\/([\w-]+\.css)"\);\n?/g, (_, name) => inlineImports(join(SRC, name)) + "\n");
const css = inlineImports(join(SRC, "styles.css"));
const cssName = `styles.${createHash("sha256").update(css).digest("hex").slice(0, 10)}.css`;
writeFileSync(join(DIST, cssName), css);
cpSync(join(SRC, "fonts"), join(DIST, "fonts"), { recursive: true });
cpSync(join(SRC, "images"), join(DIST, "images"), { recursive: true });
cpSync(join(SRC, "favicon.svg"), join(DIST, "favicon.svg"));
cpSync(join(SRC, "images", "apple-touch-icon.png"), join(DIST, "apple-touch-icon.png"));
cpSync(join(SRC, "_headers"), join(DIST, "_headers"));

// ---------- shared parts ----------
const ICON_DOWNLOAD = `<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>`;

function head({ title, description, path, extra = "", noindex = false }) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${SITE}${path}">
<meta name="robots" content="${noindex ? "noindex, follow" : "index, follow, max-snippet:-1, max-image-preview:large"}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="PayrollRTI">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:image" content="${SITE}/images/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="HMRC’s Basic PAYE Tools running in its own Mac window">
<meta property="og:locale" content="en_GB">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0D352C">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/rethink-sans-latin-var.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/public-sans-latin-var.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/${cssName}">
<link rel="alternate" type="text/markdown" href="/llms.txt" title="Summary for AI assistants">
${extra}</head>
<body>
<a class="skip" href="#main">Skip to main content</a>
`;
}

function header(current, anchors) {
  const item = (href, label) => `<li><a href="${href}"${current === href ? ' aria-current="page"' : ""}>${label}</a></li>`;
  return `<header class="site-header">
<div class="wrap">
<a class="brand" href="/"><span class="brand-mark" aria-hidden="true">£</span>PayrollRTI</a>
<nav class="nav" aria-label="Main">
<ul>
${anchors ? anchors.map(([href, label]) => item(href, label)).join("\n") : item("/", "Home")}
${item("/releases/", "Release notes")}
${item(REPO, "GitHub")}
</ul>
</nav>
</div>
</header>
`;
}

const footer = `<footer class="site-footer">
<div class="wrap">
<div class="about">
<p class="name">PayrollRTI</p>
<p>Made by <a href="${SOTP}">seatofthepants.net</a>. Free and open source under the MIT licence.</p>
<p>This site uses no cookies and no tracking.</p>
<p class="small">PayrollRTI is not made, endorsed or supported by HMRC. Basic PAYE Tools is HMRC’s software.</p>
</div>
<ul>
<li><a href="${REPO}">Source code on GitHub</a></li>
<li><a href="/releases/">Release notes</a></li>
${GUIDE_LINKS.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join("\n")}
<li><a href="${REPO}/issues">Report a problem</a></li>
<li><a href="${HMRC_BPT}">Get Basic PAYE Tools from GOV.UK</a></li>
</ul>
</div>
</footer>
</body>
</html>
`;

function picture(stem, widths, alt, sizes, attrs = "") {
  const [w1, w2] = widths;
  const dims = { "basic-paye-tools-on-mac": [2000, 1297], starting: [1200, 396], "bpt-not-installed": [1200, 509], "dmg-window": [1200, 796], "choose-engine": [1600, 1216] }[stem];
  const srcset = (ext) => `/images/${stem}-${w1}.${ext} ${w1}w, /images/${stem}-${w2}.${ext} ${w2}w`;
  const avif = existsSync(join(SRC, "images", `${stem}-${w1}.avif`)) ? `<source type="image/avif" srcset="${srcset("avif")}" sizes="${sizes}">` : "";
  return `<picture>${avif}<source type="image/webp" srcset="${srcset("webp")}" sizes="${sizes}"><img src="/images/${stem}-${w1}.webp" width="${dims[0]}" height="${dims[1]}" alt="${esc(alt)}" ${attrs}></picture>`;
}

// ---------- home ----------
const metaList = (items) => items.filter(Boolean).map((item) => `<li>${item}</li>`).join("");
const heroFacts = metaList(["Free and open source", "macOS 15 Sequoia, 26 Tahoe, 27 Golden Gate and later", "Apple silicon and Intel", version ? `Version ${esc(version)}` : null]);
const ctaMeta = metaList([countText ? `Downloaded ${countText} times` : null, version ? `Version ${esc(version)}` : null, `<a href="/releases/">What’s new</a>`]);

const renderFaq = (list) => list.map((f) => `<details${f.open ? " open" : ""}>
<summary>${esc(f.q)}<span class="plus" aria-hidden="true">+</span></summary>
<p class="answer">${f.a}</p>
</details>`).join("\n");
const faqJsonld = (list) => ({ "@type": "FAQPage", mainEntity: list.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: stripTags(f.a) } })) });
const jsonldScript = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>\n`;

// The newest pre-release, offered on /beta/ only while it's newer than the latest release.
const beta = prereleases[0] || null;
const betaIsCurrent = Boolean(beta && (!latest || beta.published_at > latest.published_at));
const betaDownloadUrl = beta?.dmg?.url || beta?.html_url || `${REPO}/releases`;
const betaNotesUrl = beta?.html_url || `${REPO}/releases`;

const jsonld = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "SoftwareApplication",
      name: "PayrollRTI",
      description: "Free, open-source macOS app that runs HMRC Basic PAYE Tools on macOS Sequoia (15), Tahoe (26) and Golden Gate (27) without Terminal commands, and on Apple silicon without Rosetta, ready for macOS 28, by running HMRC's Linux version natively.",
      applicationCategory: "BusinessApplication",
      applicationSubCategory: "Payroll",
      operatingSystem: "macOS 15 or later",
      processorRequirements: "Apple silicon or Intel",
      ...(version ? { softwareVersion: version } : {}),
      downloadUrl,
      license: "https://opensource.org/licenses/MIT",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "GBP" },
      author: { "@type": "Organization", name: "seatofthepants.net Ltd", url: SOTP },
      codeRepository: REPO,
      screenshot: `${SITE}/images/basic-paye-tools-on-mac-2000.webp`,
      url: `${SITE}/`,
    },
    faqJsonld(faq),
  ],
};

const home = head({
  title: "Use HMRC Basic PAYE Tools on macOS 27 Golden Gate, Tahoe and Sequoia | PayrollRTI",
  description: "Basic PAYE Tools stuck on “Starting application” or not opening on macOS 27 Golden Gate, 26 Tahoe or 15 Sequoia? PayrollRTI is a free app that runs HMRC’s Basic PAYE Tools with a double-click. No Terminal, and no Rosetta on Apple silicon, ready for macOS 28.",
  path: "/",
  extra: jsonldScript(jsonld),
}) + header("/", [["#engines", "Two ways to run it"], ["#care", "Your payroll data"], ["#install", "How to install"], ["#faq", "Questions"]]) + `<main id="main">

<section class="hero" aria-labelledby="hero-title">
<div class="wrap">
<div class="app-icon" aria-hidden="true">£</div>
<h1 id="hero-title">Keep Basic PAYE Tools working on your Mac.</h1>
<p class="lede">PayrollRTI opens HMRC’s payroll software with a double-click, and runs it without Rosetta, ready for macOS 28.</p>
<div class="actions">
<a class="btn btn-gold" href="${esc(downloadUrl)}">${ICON_DOWNLOAD}Download for Mac</a>
<a class="btn btn-ghost" href="${esc(releaseUrl)}">Get it from GitHub Releases</a>
</div>
<ul class="meta">${heroFacts}</ul>
<div class="hero-shot">${picture("basic-paye-tools-on-mac", [1000, 2000], "HMRC’s Basic PAYE Tools home page open in its own Mac window, run by PayrollRTI", "(max-width: 1120px) 100vw, 1080px", 'fetchpriority="high"')}</div>
</div>
</section>

<div class="notice"><p>PayrollRTI is a free community tool. It is not made or endorsed by HMRC. Basic PAYE Tools itself is HMRC’s software.</p></div>

<section class="section" aria-labelledby="problem-title">
<div class="wrap split">
<div class="copy">
<h2 class="h2" id="problem-title">Two things stop Basic PAYE Tools working on a Mac</h2>
<p>Basic PAYE Tools (BPT) is HMRC’s free payroll software for employers with fewer than 10 employees. You use it to send your payroll to HMRC each time you pay your staff, under Real Time Information (RTI).</p>
<p><strong>It no longer opens by itself.</strong> Since macOS Sequoia, BPT’s background service doesn’t start, so it sits on “Starting application” or never opens. HMRC’s fix is to type commands into the Terminal app every time you run payroll.</p>
<p><strong>Rosetta is going.</strong> HMRC’s Mac app is built for Intel Macs, so on Apple silicon it runs through Rosetta. Apple say macOS 27 Golden Gate is the last version with full Rosetta.</p>
<p><a href="${HMRC_HELP}">Read HMRC’s help page about this issue</a></p>
</div>
<div class="compare">
<div class="card-dark" data-nosnippet>
<p class="label">HMRC’s workaround</p>
<ol>
<li>Open the Terminal app</li>
<li>Type in a set of commands</li>
<li>Keep the Terminal window open while you do payroll</li>
<li>Press Ctrl+C when you have finished</li>
</ol>
</div>
<div class="card-light">
<div class="app-icon" aria-hidden="true">£</div>
<div>
<p class="big">Double-click PayrollRTI. That’s it.</p>
</div>
</div>
</div>
</div>
</section>

<section class="section section-alt" id="said" aria-labelledby="said-title">
<div class="wrap">
<h2 class="h2" id="said-title">From people running payroll on a Mac</h2>
<p class="sub">About PayrollRTI 0.1, from an <a href="${APPLE_THREAD}">Apple Support Community thread</a> on Basic PAYE Tools not opening. Apple closed the forum in November 2026; the links go to the Internet Archive’s copy.</p>
<div class="quotes">
<figure class="quote">
<blockquote cite="${APPLE_REPLY_USER}"><p>“The software is amazing, thank you for providing it. The HMRC suggestion worked but was a bit clunky. The PAYE Tools software now loads faster than ever before.”</p></blockquote>
<figcaption>A Mac user, October 2026. <a href="${APPLE_REPLY_USER}">Read the archived reply</a></figcaption>
</figure>
<figure class="quote">
<blockquote cite="${APPLE_REPLY_STARTER}"><p>“This is perfect! Why doesn’t HMRC tell us about this working app?”</p></blockquote>
<figcaption>The person who started the thread, October 2026. <a href="${APPLE_REPLY_STARTER}">Read the archived reply</a></figcaption>
</figure>
</div>
</div>
</section>

<section class="section" id="macos" aria-labelledby="macos-title">
<div class="wrap narrow">
<h2 class="h2" id="macos-title">Basic PAYE Tools on each version of macOS</h2>
<p class="sub">What happens to HMRC’s Mac app on an Apple silicon Mac, and what PayrollRTI does about it.</p>
<div class="table-wrap"><table class="mac-table">
<caption>Basic PAYE Tools by macOS version</caption>
<thead><tr><th scope="col">macOS</th><th scope="col">HMRC’s Mac app on its own</th><th scope="col">With PayrollRTI</th></tr></thead>
<tbody>
<tr><th scope="row">14 Sonoma and earlier</th><td>Opens normally</td><td>Optional: one click from the menu bar, backup when you quit</td></tr>
<tr><th scope="row">15 Sequoia and 26 Tahoe</th><td>Won’t open without HMRC’s Terminal workaround</td><td>Opens with a double-click</td></tr>
<tr><th scope="row">27 Golden Gate</th><td>Won’t open without the workaround. The last macOS with full Rosetta</td><td>Opens with a double-click, through Rosetta or without it</td></tr>
<tr><th scope="row">28, due in 2027</th><td>Apple say Intel apps will stop running, apart from some older games</td><td>Runs HMRC’s Linux version natively, with no Rosetta</td></tr>
</tbody>
</table></div>
<p class="table-note">Intel Macs don’t use Rosetta, and macOS 26 Tahoe is the last version for them, so HMRC’s Mac app keeps working there.</p>
</div>
</section>

<section class="section section-alt" id="engines" aria-labelledby="engines-title">
<div class="wrap">
<h2 class="h2 center" id="engines-title">Two ways to run Basic PAYE Tools</h2>
<p class="sub center">Both run HMRC’s own Basic PAYE Tools on the same payroll data. Choose when you first open PayrollRTI, and change it later in Settings.</p>
<figure class="engine-shot">${picture("choose-engine", [800, 1600], "PayrollRTI asking how to run Basic PAYE Tools: HMRC’s Linux version, run by PayrollRTI, recommended for Apple silicon Macs, or HMRC’s Mac app, which runs through Rosetta", "(max-width: 1000px) 100vw, 960px", 'loading="lazy"')}</figure>
<div class="engines">
<article class="engine recommended" aria-labelledby="engine-linux">
<h3 id="engine-linux">HMRC’s Linux version, run by PayrollRTI</h3>
<p class="engine-for">Recommended for Apple silicon Macs</p>
<ul>
<li>Built to keep working without Rosetta, which Apple will remove in macOS 28.</li>
<li>Nothing extra to install: no Rosetta, and no HMRC installer to run.</li>
<li>When HMRC release a new version, PayrollRTI downloads it for you.</li>
<li>Downloaded from GOV.UK and run unchanged: the same screens, calculations and submissions to HMRC.</li>
</ul>
<p class="engine-needs">Needs an Apple silicon Mac (M1 or later) and a download of about 190 MB from GOV.UK.</p>
</article>
<article class="engine" aria-labelledby="engine-mac">
<h3 id="engine-mac">HMRC’s Mac app</h3>
<p class="engine-for">For Intel Macs, or Apple silicon until Rosetta goes</p>
<ul>
<li>The Basic PAYE Tools you install from GOV.UK into your Applications folder.</li>
<li>On Apple silicon it runs through Rosetta, which PayrollRTI can install for you.</li>
<li>Apple will remove Rosetta after macOS 27, so on Apple silicon it has a limited life.</li>
<li>New versions come from HMRC’s installer, as they do now.</li>
</ul>
<p class="engine-needs">Works on Intel and Apple silicon Macs.</p>
</article>
</div>
</div>
</section>

<section class="section" id="care" aria-labelledby="care-title">
<div class="wrap narrow">
<h2 class="h2" id="care-title">Looking after your payroll data</h2>
<p class="sub">Running HMRC’s Linux version is new. Five habits keep your payroll safe, whichever way you run it.</p>
<ol class="care">
<li><strong>Back up before you start.</strong> In Basic PAYE Tools, choose Backup your data, and keep a copy off your Mac, on a USB stick or in cloud storage.</li>
<li><strong>PayrollRTI backs up too.</strong> Before it downloads the Linux version, and before any update that changes your data, it saves a backup in <code>~/HMRC/payetools-rti/backups</code>. You can always restore your data from these in Basic PAYE Tools.</li>
<li><strong>Updates only go forward.</strong> A newer Basic PAYE Tools updates your payroll data when it first starts, and older versions can’t open it afterwards. PayrollRTI checks first and won’t start a copy that’s too old.</li>
<li><strong>Match versions before you switch back.</strong> If the Linux version moves to a new release, install the same release of HMRC’s Mac app from GOV.UK before you switch to it.</li>
<li><strong>Run Basic PAYE Tools one way at a time.</strong> Don’t use HMRC’s Terminal workaround or another copy of Basic PAYE Tools while PayrollRTI is running it.</li>
</ol>
<div class="callout"><p><strong>If something looks wrong, stop and keep your backups.</strong> <a href="${REPO}/issues">Report it on GitHub</a>, and restore your last good backup in Basic PAYE Tools. For questions about your payroll itself, contact HMRC.</p></div>
</div>
</section>

<section class="section section-alt" id="install" aria-labelledby="install-title">
<div class="wrap">
<h2 class="h2 center" id="install-title">How to run Basic PAYE Tools on your Mac</h2>
<p class="sub center">It takes a few minutes, and you only do it once. PayrollRTI is signed and notarised by Apple.</p>
<ol class="steps">
<li class="step">
<div class="step-art" role="img" aria-label="The PayrollRTI download in your browser’s downloads list">
<div class="mock mock-dl">
<span class="t">Downloads</span>
<div class="mock-row">
<span class="mock-file"><span class="mini-icon">£</span></span>
<div class="grow"><div class="mock-name">PayrollRTI.dmg</div><div class="mock-bar"></div></div>
</div>
</div>
</div>
<div class="step-body">
<span class="step-num">1</span>
<h3>Download PayrollRTI</h3>
<p>Back up your payroll first. Then select the Download for Mac button. The file goes into your Downloads folder.</p>
</div>
</li>
<li class="step">
<div class="step-art">${picture("dmg-window", [600, 1200], "The PayrollRTI disk image window, with an arrow from the PayrollRTI icon to the Applications folder and the words Drag PayrollRTI into Applications", "260px", 'class="step-capture" loading="lazy"')}</div>
<div class="step-body">
<span class="step-num">2</span>
<h3>Drag it to Applications</h3>
<p>Open the file and drag PayrollRTI onto Applications. If you already have PayrollRTI, choose Replace.</p>
</div>
</li>
<li class="step">
<div class="step-art">${picture("choose-engine", [800, 1600], "PayrollRTI’s screen for choosing how to run Basic PAYE Tools", "256px", 'class="step-shot" loading="lazy"')}</div>
<div class="step-body">
<span class="step-num">3</span>
<h3>Choose how to run it</h3>
<p>Open PayrollRTI and pick HMRC’s Linux version, which it downloads from GOV.UK for you, or HMRC’s Mac app. From now on PayrollRTI updates itself.</p>
</div>
</li>
</ol>
</div>
</section>

<section class="section" id="faq" aria-labelledby="faq-title">
<div class="wrap narrow">
<h2 class="h2 center" id="faq-title">Common questions</h2>
<div class="faq">
${renderFaq(faq)}
</div>
<h3 class="guides-title">Guides</h3>
<ul class="guides-list">
${GUIDE_LINKS.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join("\n")}
</ul>
</div>
</section>

<section class="section section-alt" id="thanks" aria-labelledby="thanks-title">
<div class="wrap narrow">
<h2 class="h2" id="thanks-title">With thanks to Angus Forrest</h2>
<p class="thanks">Running HMRC’s Linux version on a Mac started with Angus Forrest’s write-up, <a href="${ANGUS_POST}">Run Basic PAYE Tools on MacOS</a>. He took HMRC’s Mac and Linux builds apart and showed that they are the same Python and Django program in different packaging, that the Linux build’s server runs on its own, and how Basic PAYE Tools finds HMRC’s updates. PayrollRTI builds on that work to run the Linux version natively on Apple silicon.</p>
</div>
</section>

<section class="cta" aria-labelledby="cta-title">
<div class="wrap">
<h2 class="h2" id="cta-title">Get back to running payroll</h2>
<p class="sub">Free to download. No account, no sign-up.</p>
<div class="actions">
<a class="btn btn-gold" href="${esc(downloadUrl)}">${ICON_DOWNLOAD}Download for Mac</a>
<a class="btn btn-ghost" href="${esc(releaseUrl)}">Get it from GitHub Releases</a>
</div>
<ul class="meta">${ctaMeta}</ul>
</div>
</section>

</main>
` + footer;

// ---------- beta ----------
// Not indexed. Offers the newest pre-release while it's newer than the latest release; otherwise says there's no beta.
const betaPage = head({
  title: betaIsCurrent ? `PayrollRTI ${beta.version} beta | PayrollRTI` : "No beta right now | PayrollRTI",
  description: betaIsCurrent ? "A test version of PayrollRTI, newer than the latest release." : "There is no PayrollRTI beta at the moment. The latest release is the newest version.",
  path: "/beta/",
  noindex: true,
}) + header("/beta/") + `<main id="main" class="statuspage">
<div class="wrap">
${betaIsCurrent ? `<h1 class="h2">PayrollRTI ${esc(beta.version)} beta</h1>
<p>A test version, newer than the latest release${version ? ` (${esc(version)})` : ""}. Back up your payroll in Basic PAYE Tools before you try it.</p>
<div class="actions">
<a class="btn btn-gold btn-sm" href="${esc(betaDownloadUrl)}">${ICON_DOWNLOAD}Download the beta</a>
</div>
<p><a href="${esc(betaNotesUrl)}">What’s in this beta, on GitHub</a></p>
<p><a href="/">Or use the latest release</a></p>` : `<h1 class="h2">No beta right now</h1>
<p>${version ? `PayrollRTI ${esc(version)} is the latest version.` : "The latest release is the newest version."} There’s nothing newer to test at the moment.</p>
<div class="actions">
<a class="btn btn-gold btn-sm" href="${esc(downloadUrl)}">${ICON_DOWNLOAD}Download the latest release</a>
</div>
<p><a href="/releases/">See what’s new in each version</a></p>`}
</div>
</main>
` + footer;

// ---------- releases ----------
const releaseHtml = releases.length
  ? releases.map((r, i) => `<article class="release${i === 0 ? " latest" : ""}" aria-labelledby="r-${i}">
<div class="release-head">
<div class="left"><h2 id="r-${i}">Version ${esc(r.version)}</h2>${i === 0 ? '<span class="badge">Latest</span>' : ""}</div>
<time datetime="${esc(r.published_at)}">${longDate(r.published_at)}</time>
</div>
<div class="notes">${markdown(withoutDiffLinks(r.body)) || "<p>No notes for this release.</p>"}</div>
${i === 0 && r.dmg ? `<a class="btn btn-gold btn-sm" href="${esc(r.dmg.url)}">${ICON_DOWNLOAD}Download this version</a>\n` : ""}<p class="more"><a href="${esc(r.html_url)}">See this release on GitHub</a></p>
</article>`).join("\n")
  : `<div class="empty"><p>Release notes will appear here shortly. In the meantime, <a href="${REPO}/releases">see all releases on GitHub</a>.</p></div>`;

const releasesPage = head({
  title: "Release notes | PayrollRTI",
  description: "What has changed in each version of PayrollRTI, the free app that runs HMRC's Basic PAYE Tools on modern Macs.",
  path: "/releases/",
}) + header("/releases/") + `<main id="main" class="page">
<div class="wrap narrow">
<p><a href="/">Back to PayrollRTI</a></p>
<h1>Release notes</h1>
<p class="intro">What has changed in each version of PayrollRTI. This list comes straight from <a href="${REPO}/releases">our releases on GitHub</a>.</p>
<div class="releases">
${releaseHtml}
</div>
<div class="callout"><p><strong>Looking for HMRC’s own updates?</strong> PayrollRTI tells you when HMRC releases a new version of Basic PAYE Tools. You can also check the <a href="${HMRC_BPT}">Basic PAYE Tools page on GOV.UK</a>.</p></div>
</div>
</main>
` + footer;

// ---------- stats ----------
const rows = csv.trim().split("\n").slice(1).filter(Boolean).map((l) => { const [date, v, c] = l.split(","); return { date, v, c: Number(c) }; });
const totalsByDate = new Map();
for (const r of rows) totalsByDate.set(r.date, (totalsByDate.get(r.date) || 0) + r.c);
const dates = [...totalsByDate.keys()].sort();
const daily = dates.slice(1).map((d, i) => ({ date: d, n: Math.max(0, totalsByDate.get(d) - totalsByDate.get(dates[i])) })).slice(-90);

function chart() {
  if (daily.length < 2) return `<p class="muted">The daily chart appears after a few days of data.</p>`;
  const W = 900, H = 260, pad = { l: 44, r: 8, t: 12, b: 28 };
  const max = Math.max(1, ...daily.map((d) => d.n));
  const bw = Math.min(28, (W - pad.l - pad.r) / daily.length);
  const y = (n) => pad.t + (H - pad.t - pad.b) * (1 - n / max);
  const bars = daily.map((d, i) => `<rect class="bar" x="${(pad.l + i * bw + 1).toFixed(1)}" y="${y(d.n).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${(H - pad.b - y(d.n)).toFixed(1)}" rx="2"><title>${d.date}: ${d.n}</title></rect>`).join("");
  const ticks = [0, Math.round(max / 2), max].map((t) => `<text class="tick" x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" font-size="12">${t}</text><line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`).join("");
  const labels = `<text class="tick" x="${pad.l}" y="${H - 8}" font-size="12">${daily[0].date}</text><text class="tick" x="${W - pad.r}" y="${H - 8}" text-anchor="end" font-size="12">${daily.at(-1).date}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Downloads per day, ${daily[0].date} to ${daily.at(-1).date}. Highest day: ${max}.">${ticks}${bars}${labels}</svg>`;
}
const byVersion = Object.entries(stats.byVersion || {});
const last7 = daily.slice(-7).reduce((a, d) => a + d.n, 0);
// Where visitors came from. data/referrers.csv is written by the data Action from the counts
// functions/_middleware.js keeps: the referring site's name and the landing page, nothing else.
const refFile = join(DATA, "referrers.csv");
const refRows = existsSync(refFile)
  ? readFileSync(refFile, "utf8").trim().split("\n").slice(1).filter(Boolean).map((l) => { const [date, source, page, n] = l.split(","); return { date, source, page, n: Number(n) || 0 }; })
  : [];
const refSince = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
const tally = (rows, key) => {
  const m = new Map();
  for (const r of rows) { const t = m.get(r[key]) || { recent: 0, all: 0 }; t.all += r.n; if (r.date >= refSince) t.recent += r.n; m.set(r[key], t); }
  return [...m.entries()].sort((a, b) => b[1].recent - a[1].recent || b[1].all - a[1].all);
};
const refDates = [...new Set(refRows.map((r) => r.date))].sort();
const refTable = (caption, label, list) => `<div class="table-wrap"><table>
<caption>${caption}</caption>
<thead><tr><th scope="col">${label}</th><th scope="col" class="num">Last 30 days</th><th scope="col" class="num">Since ${esc(refDates[0])}</th></tr></thead>
<tbody>${list.map(([name, t]) => `<tr><td>${esc(name)}</td><td class="num">${fmt(t.recent)}</td><td class="num">${fmt(t.all)}</td></tr>`).join("")}</tbody>
</table></div>`;
const referrersHtml = `<h2 class="chart-title stats-h2">Where visitors came from</h2>
<p class="intro">Visits that started on this site, by the site they came from. We count the name of the referring site and the page landed on, and nothing about the visitor: no cookies, no IP addresses. “Direct or from an app” is a typed address, a bookmark, or a link opened from an email or messaging app. “Another site that hides its address” is a link on a website that doesn’t say where it is. Until 8 December 2026 both were counted together as “Direct or unknown”, along with more automated visits than now. “Other sites” are sites that each sent only a visit or two, counted together. A few automated visits still slip through, so read it as a trend.</p>
${refRows.length ? refTable("Visits by where they came from", "Came from", tally(refRows, "source")) + "\n" + refTable("Visits by the page they landed on", "Landed on", tally(refRows, "page")) : `<p class="muted">Counts appear here a day or two after the first visits are recorded.</p>`}`;

const statsPage = head({ title: "Download numbers | PayrollRTI", description: "PayrollRTI download numbers.", path: "/stats/", noindex: true }) + header("/stats/") + `<main id="main" class="page">
<div class="wrap narrow">
<p><a href="/">Back to PayrollRTI</a></p>
<h1>Download numbers</h1>
<p class="intro">Counted by GitHub for each release file. Includes repeat and automated downloads, so read it as a trend. ${stats.updatedAt ? `Updated ${longDate(stats.updatedAt)}.` : "Not updated yet."}</p>
<div class="stat-grid">
<div class="stat"><p class="n">${fmt(stats.total || 0)}</p><p class="l">Downloads in total</p></div>
<div class="stat"><p class="n">${daily.length ? fmt(last7) : "None yet"}</p><p class="l">In the last 7 days</p></div>
<div class="stat"><p class="n">${releases.length}</p><p class="l">Releases</p></div>
</div>
<div class="chart"><h2 class="chart-title">Downloads per day</h2>${chart()}</div>
<div class="table-wrap"><table>
<caption>Downloads by version</caption>
<thead><tr><th scope="col">Version</th><th scope="col" class="num">Downloads</th></tr></thead>
<tbody>${byVersion.length ? byVersion.map(([v, n]) => `<tr><td>${esc(v)}</td><td class="num">${fmt(n)}</td></tr>`).join("") : `<tr><td colspan="2">No data yet.</td></tr>`}</tbody>
</table></div>
${referrersHtml}
</div>
</main>
` + footer;

// ---------- 404 ----------
const notFound = head({ title: "Page not found | PayrollRTI", description: "This page could not be found.", path: "/404.html", noindex: true }) + header("") + `<main id="main" class="statuspage">
<div class="wrap">
<h1 class="h2">Page not found</h1>
<p>The page you’re looking for isn’t here.</p>
<p><a href="/">Go to the PayrollRTI home page</a></p>
</div>
</main>
` + footer;

// ---------- guides ----------
// One page for each thing people type into a search engine when Basic PAYE Tools lets them down.
// Each says plainly when PayrollRTI is not the answer. GUIDE_LINKS (top of this file) lists them for the home page, footer and llms.txt.
const HMRC_SOFTWARE = "https://www.gov.uk/payroll-software";
const CMD_CD = 'cd "/Applications/Basic PAYE (Pay As You Earn) Tools.app/Contents/Helpers/rti.app/Contents/MacOS"';
const CMD_RUN = "./rti runserver 46729";
const CMD_URL = "http://127.0.0.1:46729/";
const guideDownload = `<p><a class="btn btn-gold btn-sm" href="${esc(downloadUrl)}">${ICON_DOWNLOAD}Download PayrollRTI for Mac</a></p>
<p class="guide-small">Free and open source${version ? `, version ${esc(version)}` : ""}. Needs macOS 15 Sequoia or later. <a href="/#install">How to install it</a></p>`;
const guideNotice = `<div class="callout"><p><strong>PayrollRTI is a free community tool.</strong> It is not made, endorsed or supported by HMRC. Basic PAYE Tools itself is HMRC’s software. For questions about your payroll, contact HMRC.</p></div>`;

const guideDonts = `<h2 id="first">Before you try anything else</h2>
<ul>
<li><strong>Don’t uninstall Basic PAYE Tools to fix it.</strong> The app is not damaged, so reinstalling is unlikely to help, and it puts your payroll records at risk if anything goes wrong.</li>
<li><strong>Don’t delete the <code>HMRC</code> folder.</strong> It is in your home folder and holds your payroll records. If you can’t get into Basic PAYE Tools to make a backup, copy that whole folder to a USB stick or cloud storage before you change anything.</li>
<li><strong>Back up as soon as you are in.</strong> In Basic PAYE Tools, choose Backup your data, and keep a copy off your Mac.</li>
<li><strong>Allow the files if security software blocks them.</strong> HMRC say some security products flag Basic PAYE Tools’ files, including <code>rti</code> and <code>bptshell</code>, and that it is safe to allow them.</li>
<li><strong>Run it one way at a time.</strong> Don’t open the normal Basic PAYE Tools app while the Terminal workaround or PayrollRTI is running it.</li>
</ul>`;

function guide({ path, crumb, title, description, h1, intro, body, faqs }) {
  const others = GUIDE_LINKS.filter(([href]) => href !== path);
  const [, , updated, published] = GUIDE_LINKS.find(([href]) => href === path);
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "PayrollRTI", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: crumb, item: `${SITE}${path}` },
      ] },
      { "@type": "Article", headline: stripTags(h1), description, datePublished: published, dateModified: updated, mainEntityOfPage: `${SITE}${path}`,
        author: { "@type": "Organization", name: "seatofthepants.net Ltd", url: SOTP }, publisher: { "@type": "Organization", name: "PayrollRTI", url: `${SITE}/` } },
      faqJsonld(faqs),
    ],
  };
  return head({ title, description, path, extra: jsonldScript(ld) }) + header(path) + `<main id="main" class="page guide">
<div class="wrap narrow">
<p><a href="/">Back to PayrollRTI</a></p>
<h1>${h1}</h1>
<p class="guide-small">Updated <time datetime="${updated}">${longDate(updated)}</time></p>
<p class="intro">${intro}</p>
${body}
<h2 id="questions">Common questions</h2>
<div class="faq">
${renderFaq(faqs)}
</div>
<h2 id="more">More help</h2>
<ul>
${others.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join("\n")}
<li><a href="/#faq">All the common questions about PayrollRTI</a></li>
</ul>
${guideNotice}
</div>
</main>
` + footer;
}

const guideNotOpening = guide({
  path: "/basic-paye-tools-not-opening-on-mac/",
  crumb: "Basic PAYE Tools not opening on Mac",
  title: "Basic PAYE Tools not opening on Mac? Why, and how to fix it | PayrollRTI",
  description: "Basic PAYE Tools won’t open, hangs on “Starting application” or stopped working after a macOS update? What causes it on Sequoia, Tahoe and Golden Gate, HMRC’s workaround, and the free app that fixes it.",
  h1: "Basic PAYE Tools not opening on your Mac",
  intro: "If HMRC’s Basic PAYE Tools stopped opening after a macOS update, the cause is nearly always the same one, and your payroll data is still there. This page explains what is going on and the two ways to get back in.",
  body: `<h2 id="symptoms">What you see</h2>
<ul>
<li>You open Basic PAYE Tools and nothing happens.</li>
<li>The window sits on “Starting application” and never moves on.</li>
<li>It worked until you updated your Mac to macOS 15 Sequoia, 26 Tahoe or 27 Golden Gate.</li>
</ul>
<h2 id="why">Why it happens</h2>
<p>Basic PAYE Tools is two things: the window you see, and a service that runs in the background and does the work. Since macOS Sequoia that background service no longer starts by itself, so the window waits for it forever.</p>
<p>HMRC acknowledge the problem on macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate on <a href="${HMRC_HELP}">their help page</a>. Nothing is wrong with your Mac, and you have not done anything wrong.</p>
<p>Your payroll data is kept in the <code>HMRC</code> folder in your home folder, not inside the app, and it opens as before once Basic PAYE Tools is running.</p>
${guideDonts}
<h2 id="fix">Fix 1: open it with PayrollRTI</h2>
<p>PayrollRTI is a free Mac app that starts the background service for you, opens Basic PAYE Tools in its own window, and stops the service cleanly when you quit. You install it once, then double-click it whenever you run payroll.</p>
<ol>
<li>Quit Basic PAYE Tools if it is stuck.</li>
<li>Download PayrollRTI and drag it to Applications.</li>
<li>Open PayrollRTI. Basic PAYE Tools appears, with your payroll data as you left it.</li>
</ol>
${guideDownload}
<h2 id="workaround">Fix 2: HMRC’s Terminal workaround</h2>
<p>HMRC’s own answer is to start the background service by hand. You open the Terminal app, type two commands, keep the Terminal window open while you do payroll in your web browser, and press Ctrl+C when you finish. You repeat this every time.</p>
<p><a href="/rti-runserver-46729/">The Terminal commands, step by step, and what they do</a></p>
<h2 id="other">When it is a different problem</h2>
<p>PayrollRTI fixes the problem above. It does not fix these.</p>
<ul>
<li><strong>macOS 27 Golden Gate in particular.</strong> It is the same problem and the same two fixes, with one extra thing to know about Rosetta. <a href="/basic-paye-tools-macos-27-golden-gate/">How to run Basic PAYE Tools on macOS 27 Golden Gate</a></li>
<li><strong>An older macOS.</strong> On macOS 14 Sonoma and earlier, Basic PAYE Tools should open normally, and PayrollRTI needs macOS 15 or later. If a new Basic PAYE Tools won’t run on an older Mac, check which versions of macOS HMRC support on the <a href="${HMRC_BPT}">Basic PAYE Tools page on GOV.UK</a>.</li>
<li><strong>A fault in HMRC’s own release.</strong> In April 2025 many people saw “The application encountered an error in the startup process” straight after the new tax year’s update. That was a fault in HMRC’s release, and no other app can repair one of those. If Basic PAYE Tools breaks right after an HMRC update, look at <a href="${HMRC_HELP}">HMRC’s list of current issues</a> and download the newest version from GOV.UK.</li>
<li><strong>Security software.</strong> HMRC say some security products flag Basic PAYE Tools’ files. If yours does, allow them, following HMRC’s help page.</li>
<li><strong>Windows.</strong> PayrollRTI is for Macs only. On Windows, contact HMRC’s online services helpdesk.</li>
</ul>`,
  faqs: [
    { q: "Why did Basic PAYE Tools stop opening after I updated macOS?", a: "Since macOS Sequoia, the part of Basic PAYE Tools that runs in the background no longer starts by itself, so the app hangs on “Starting application” or never appears. HMRC acknowledge this on macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate.", open: true },
    { q: "Have I lost my payroll data?", a: "The problem is with starting the app, not with your data. Your payroll records stay in the HMRC folder on your Mac and open as before once Basic PAYE Tools is running. Make a backup in Basic PAYE Tools as soon as you are back in, and keep a copy off your Mac." },
    { q: "Has HMRC fixed Basic PAYE Tools for Mac?", a: `In November 2026, <a href="${HMRC_HELP}">HMRC’s help page</a> still gives the Terminal workaround for macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate. Check that page for the latest.` },
    { q: "Do I need to reinstall Basic PAYE Tools to use PayrollRTI?", a: "No. PayrollRTI can open the Basic PAYE Tools you already have in Applications. On an Apple silicon Mac it can instead download HMRC’s Linux version from GOV.UK and run that, with no Rosetta. Both use the same payroll data." },
  ],
});

const guideGoldenGate = guide({
  path: "/basic-paye-tools-macos-27-golden-gate/",
  crumb: "Basic PAYE Tools on macOS 27 Golden Gate",
  title: "How to run Basic PAYE Tools on macOS 27 Golden Gate | PayrollRTI",
  description: "HMRC’s Basic PAYE Tools doesn’t open by itself on macOS 27 Golden Gate. The two ways to run it: HMRC’s Terminal workaround, or PayrollRTI, a free app that opens it with a double-click. Plus what to do before macOS 28.",
  h1: "How to run Basic PAYE Tools on macOS 27 Golden Gate",
  intro: "HMRC’s Basic PAYE Tools does not open by itself on macOS 27 Golden Gate. You can run it in two ways: with HMRC’s Terminal workaround, typed in every time you do payroll, or with PayrollRTI, a free app that opens it with a double-click.",
  body: `<h2 id="payrollrti">Option 1: PayrollRTI, with no Terminal</h2>
<p>PayrollRTI is a free, open-source Mac app. It starts the part of Basic PAYE Tools that macOS 27 no longer starts, opens Basic PAYE Tools in its own window, and shuts it down cleanly when you quit.</p>
<ol>
<li>Back up your payroll if you can still get into Basic PAYE Tools on another Mac or through the workaround.</li>
<li>Download PayrollRTI and drag it to Applications.</li>
<li>Open it and choose how to run Basic PAYE Tools. On macOS 27 the recommended choice is HMRC’s Linux version, which PayrollRTI downloads from GOV.UK for you and runs without Rosetta.</li>
</ol>
${guideDownload}
<h2 id="terminal">Option 2: HMRC’s Terminal workaround</h2>
<p>This is HMRC’s own fix, from <a href="${HMRC_HELP}">their help page</a>. You repeat it each time you need Basic PAYE Tools.</p>
<ol>
<li>Close Basic PAYE Tools completely and open the Terminal app.</li>
<li>Run this line:
<pre><code>${esc(CMD_CD)}</code></pre></li>
<li>Then run this line:
<pre><code>${esc(CMD_RUN)}</code></pre></li>
<li>Leave Terminal open and go to <code>${CMD_URL}</code> in your web browser.</li>
<li>When you finish, press Ctrl+C in Terminal.</li>
</ol>
<p><a href="/rti-runserver-46729/">What each command does, and what to check if it fails</a></p>
${guideDonts}
<h2 id="rosetta">What is different about macOS 27</h2>
<ul>
<li><strong>macOS 27 only runs on Apple silicon Macs.</strong> HMRC’s Mac app is built for Intel Macs, so on macOS 27 it always runs through Rosetta.</li>
<li><strong>It is the last macOS with full Rosetta.</strong> Apple say that from macOS 28, due in 2027, Intel apps will stop running, apart from some older games. HMRC’s Mac app as it stands will not run there.</li>
<li><strong>HMRC’s Linux version needs no Rosetta.</strong> It is the same Basic PAYE Tools in different packaging, and PayrollRTI runs it natively on Apple silicon. That is the route built to keep working on macOS 28.</li>
</ul>
<p><a href="/#macos">Basic PAYE Tools on each version of macOS</a></p>`,
  faqs: [
    { q: "Does Basic PAYE Tools work on macOS 27 Golden Gate?", a: "Not on its own. On macOS 27 Golden Gate, as on 26 Tahoe and 15 Sequoia, HMRC’s Basic PAYE Tools won’t open without their Terminal workaround. With PayrollRTI it opens with a double-click.", open: true },
    { q: "I upgraded to macOS 27 and Basic PAYE Tools won’t open. Have I lost my payroll?", a: "The upgrade stops the app starting. It does not touch your payroll records, which stay in the HMRC folder in your home folder and open as before once Basic PAYE Tools is running. Don’t uninstall or delete anything, and make a backup as soon as you are back in." },
    { q: "Do I need Rosetta to run Basic PAYE Tools on macOS 27?", a: "For HMRC’s Mac app, yes, because it is built for Intel Macs. PayrollRTI can install Rosetta for you while Apple still offer it. For HMRC’s Linux version, run by PayrollRTI, no." },
    { q: "Will Basic PAYE Tools still run on macOS 28?", a: "HMRC’s Mac app needs Rosetta, and Apple say macOS 27 is the last version with full Rosetta. PayrollRTI can run HMRC’s Linux version of Basic PAYE Tools instead, which needs no Rosetta, so it is built to keep working on macOS 28 and later." },
  ],
});

const guideRunserver = guide({
  path: "/rti-runserver-46729/",
  crumb: "./rti runserver 46729",
  title: "./rti runserver 46729: the Basic PAYE Tools Terminal command explained | PayrollRTI",
  description: "What HMRC’s ./rti runserver 46729 command does, the full steps for running Basic PAYE Tools from Terminal on a Mac, what the common errors mean, and how to skip Terminal altogether.",
  h1: "What <code>./rti runserver 46729</code> does, and how to avoid typing it",
  intro: "This is the command in HMRC’s workaround for Basic PAYE Tools not opening on macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate. Here are the full steps, what each line does, and what to check when it doesn’t work.",
  body: `<h2 id="steps">HMRC’s workaround in full</h2>
<p>These are the steps from <a href="${HMRC_HELP}">HMRC’s help page</a>. You do them every time you need Basic PAYE Tools.</p>
<ol>
<li>Close Basic PAYE Tools completely.</li>
<li>Open the Terminal app. In Finder, choose Go, then Utilities, then Terminal.</li>
<li>Type or paste this line, then press Return:
<pre><code>${esc(CMD_CD)}</code></pre></li>
<li>Type or paste this line, then press Return:
<pre><code>${esc(CMD_RUN)}</code></pre></li>
<li>Leave Terminal open. Open your web browser and go to <code>${CMD_URL}</code></li>
<li>Do your payroll in the browser. Don’t open the normal Basic PAYE Tools app while this is running.</li>
<li>When you finish, go back to Terminal, hold Ctrl and press C, then close the window.</li>
</ol>
<h2 id="means">What each line does</h2>
<ul>
<li><strong>The <code>cd</code> line</strong> moves Terminal into the folder inside the Basic PAYE Tools app where its background program, called <code>rti</code>, is kept. The quotation marks matter, because the app’s name has spaces and brackets in it.</li>
<li><strong><code>${esc(CMD_RUN)}</code></strong> starts that program. It is the part of Basic PAYE Tools that does the calculations and talks to HMRC, and since macOS Sequoia it no longer starts by itself. <code>46729</code> is the port it listens on.</li>
<li><strong><code>${CMD_URL}</code></strong> is not a website. <code>127.0.0.1</code> always means “this computer”, so your browser is showing pages that come from your own Mac. Your payroll still goes to HMRC in the usual way when you send a submission.</li>
</ul>
<h2 id="errors">If it doesn’t work</h2>
<ul>
<li><strong>“No such file or directory” after the <code>cd</code> line.</strong> Usually a typing slip, missing quotation marks, or Basic PAYE Tools is not in your Applications folder. Copy the whole line, with both quotation marks.</li>
<li><strong>“command not found: rti”.</strong> The second line must start with a full stop and a slash: <code>./rti</code></li>
<li><strong>“Bad CPU type in executable”.</strong> HMRC’s Mac app is built for Intel Macs, so an Apple silicon Mac needs Rosetta to run it. This message usually means Rosetta is not installed.</li>
<li><strong>A message that the port or address is already in use.</strong> Basic PAYE Tools is probably already running, in another Terminal window or as the normal app. Quit it and try again.</li>
<li><strong>The browser can’t connect.</strong> The program in Terminal is not running. Check the Terminal window is still open and that the second command did not stop with an error.</li>
</ul>
<h2 id="skips">What the workaround leaves out</h2>
<p>When Basic PAYE Tools opens normally, HMRC’s own launcher does some housekeeping around that program. The Terminal workaround goes straight to the program and skips it:</p>
<ul>
<li>setting up the payroll database the first time you use Basic PAYE Tools</li>
<li>updating the database after a new version of Basic PAYE Tools</li>
<li>the backup Basic PAYE Tools makes when you quit</li>
</ul>
<p>So if you use the workaround, make your own backup in Basic PAYE Tools before you press Ctrl+C.</p>
<h2 id="skip">Skip the Terminal with PayrollRTI</h2>
<p>PayrollRTI is a free Mac app that does all of this for you. Double-click it and it starts the background program, runs the housekeeping steps, opens Basic PAYE Tools in its own window, and stops everything cleanly when you quit. There are no commands to type and no window to keep open.</p>
${guideDownload}
<p>Use one or the other at a time. Don’t run the Terminal workaround while PayrollRTI has Basic PAYE Tools open.</p>`,
  faqs: [
    { q: "Do I have to type the commands every time?", a: "Yes. HMRC’s help page says to repeat the steps each time you need Basic PAYE Tools. PayrollRTI replaces them with a double-click.", open: true },
    { q: "Can I close the Terminal window once Basic PAYE Tools is showing?", a: "No. The Terminal window is running Basic PAYE Tools. Closing it stops Basic PAYE Tools straight away. Keep it open until you have finished, then press Ctrl+C." },
    { q: "Is it safe to open http://127.0.0.1:46729/ in my browser?", a: "Yes. That address is your own Mac, not a site on the internet. It is the same Basic PAYE Tools, shown in your browser instead of its own window." },
    { q: "The commands worked last month and not this month. Why?", a: `Check for a typing slip first, then that Basic PAYE Tools is still in your Applications folder and is not already running. If it broke right after an HMRC update, look at <a href="${HMRC_HELP}">HMRC’s list of current issues</a>.` },
  ],
});

const guideRtiMac = guide({
  path: "/rti-software-for-mac/",
  crumb: "RTI software for Mac",
  title: "Free RTI payroll software for Mac: HMRC Basic PAYE Tools | PayrollRTI",
  description: "Need RTI payroll software that runs on a Mac? HMRC’s free Basic PAYE Tools has a Mac version for employers with fewer than 10 employees. How to get it running on macOS Sequoia, Tahoe and Golden Gate.",
  h1: "Free RTI payroll software for a Mac",
  intro: "If you pay staff in the UK, you report their pay to HMRC each time you pay them. That is Real Time Information, or RTI, and it needs payroll software. HMRC make a free one that runs on a Mac, with one catch.",
  body: `<h2 id="bpt">HMRC’s free option: Basic PAYE Tools</h2>
<p>Basic PAYE Tools is free payroll software from HMRC for employers with fewer than 10 employees. It works out tax and National Insurance for each employee and sends your RTI submissions to HMRC. You download it from <a href="${HMRC_BPT}">GOV.UK</a>, in versions for Windows, Mac and Linux.</p>
<p>Before you can use it, you must be registered with HMRC as an employer and have a login for PAYE Online.</p>
<h2 id="catch">The catch on a Mac</h2>
<ul>
<li><strong>It doesn’t open by itself.</strong> On macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate, Basic PAYE Tools hangs on “Starting application” or never opens. HMRC’s workaround is to <a href="/rti-runserver-46729/">type commands into the Terminal app</a> every time you run payroll.</li>
<li><strong>It is built for Intel Macs.</strong> On an Apple silicon Mac (M1 or later) it runs through Rosetta. Apple say macOS 27 Golden Gate is the last version with full Rosetta.</li>
</ul>
<h2 id="payrollrti">Getting it working: PayrollRTI</h2>
<p>PayrollRTI is a free, open-source Mac app that runs HMRC’s Basic PAYE Tools for you. It is not payroll software itself. The screens, the calculations and the submissions to HMRC are all HMRC’s.</p>
<ul>
<li>Basic PAYE Tools opens with a double-click, in its own Mac window. No Terminal.</li>
<li>On Apple silicon, PayrollRTI can download HMRC’s Linux version from GOV.UK and run it without Rosetta, so there is no HMRC installer to run and it is ready for macOS 28.</li>
<li>On an Intel Mac it runs the Basic PAYE Tools Mac app you install from GOV.UK.</li>
<li>Everything stays on your Mac. PayrollRTI sends no data anywhere, and has no account and no tracking.</li>
</ul>
${guideDownload}
<h2 id="macs">Which Macs it works on</h2>
<p>PayrollRTI needs macOS 15 Sequoia or later, on Apple silicon or Intel. On macOS 14 Sonoma and earlier, Basic PAYE Tools should open normally without it. <a href="/#macos">Basic PAYE Tools on each version of macOS</a></p>
<h2 id="not-right">If Basic PAYE Tools is not right for you</h2>
<p>Basic PAYE Tools is for small employers. HMRC say it is not designed for agents or bookkeepers, and it is for fewer than 10 employees. If that rules you out, HMRC keep a list of <a href="${HMRC_SOFTWARE}">recognised payroll software</a> on GOV.UK. Some of those run in a web browser, so they work on any Mac. HMRC don’t recommend one product over another, and neither do we.</p>`,
  faqs: [
    { q: "Is there free RTI payroll software for Mac?", a: "Yes. HMRC’s Basic PAYE Tools is free, has a Mac version, and is for employers with fewer than 10 employees. On macOS 15 Sequoia and later it needs HMRC’s Terminal workaround or the free PayrollRTI app to open.", open: true },
    { q: "Does Basic PAYE Tools run on Apple silicon Macs (M1, M2, M3 and later)?", a: "Yes. HMRC’s Mac app runs through Rosetta, which Apple are phasing out after macOS 27 Golden Gate. PayrollRTI can also run HMRC’s Linux version of Basic PAYE Tools on Apple silicon with no Rosetta at all." },
    { q: "Is PayrollRTI payroll software?", a: "No. PayrollRTI opens and runs HMRC’s Basic PAYE Tools on your Mac. All the payroll work is done by Basic PAYE Tools, which is HMRC’s software. PayrollRTI is not made or endorsed by HMRC." },
    { q: "How many employees can Basic PAYE Tools handle?", a: "HMRC say Basic PAYE Tools is for employers with fewer than 10 employees. For more than that, choose from HMRC’s list of recognised payroll software on GOV.UK." },
  ],
});

// ---------- text files ----------
// llms.txt: the facts an AI assistant needs, in plain Markdown. llms-full.txt adds every FAQ answer,
// built from the same data as the pages so the two can't drift apart.
// The beta lines show only while the newest pre-release is newer than the latest release.
const mdFromHtml = (html, base) => html
  .replace(/<a href="([^"]+)">([^<]+)<\/a>/g, (_, href, text) => `[${text}](${href.startsWith("#") ? `${base}${href}` : href})`)
  .replace(/<[^>]+>/g, "");
const faqMarkdown = (list, base) => list.map((f) => `### ${f.q}\n\n${mdFromHtml(f.a, base)}`).join("\n\n");

const llmsBeta = betaIsCurrent ? `
## Beta: PayrollRTI ${beta.version} (pre-release for testers)
- A test version, newer than the latest release. Back up in Basic PAYE Tools before trying it.
- Download the beta: ${betaDownloadUrl}
- What's in it: ${betaNotesUrl}
` : "";

const llms = `# PayrollRTI

> Free, open-source Mac app that runs HMRC's Basic PAYE Tools (BPT) on macOS Sequoia (15), Tahoe (26) and Golden Gate (27) without the Terminal workaround in HMRC's help page, and on Apple silicon without Rosetta, ready for macOS 28. Not made or endorsed by HMRC.

## The problem
- Basic PAYE Tools is HMRC's free payroll software for employers with fewer than 10 employees, used to send Real Time Information (RTI) payroll submissions to HMRC.
- Since macOS Sequoia, Basic PAYE Tools does not start properly on a Mac: its background service doesn't start, so it hangs on "Starting application" or never opens. HMRC acknowledge the problem on macOS 15 Sequoia, 26 Tahoe and 27 Golden Gate (macOS was called OS X until 2016). Their workaround is to open Terminal, type commands, keep the window open while running payroll, and press Ctrl+C at the end, every time.
- HMRC's Mac app is built for Intel Macs, so on Apple silicon Macs it runs through Rosetta. Apple say macOS 27 Golden Gate is the last version with full Rosetta; from macOS 28 (due 2027) only some older games keep it, so Intel-only apps stop running on Apple silicon.
- Intel Macs don't use Rosetta. macOS 26 Tahoe is the last version for Intel Macs.
${version ? `
## What PayrollRTI ${version} does (current release)` : `
## What PayrollRTI does`}
- Install PayrollRTI, then double-click it: it starts Basic PAYE Tools' background service, opens Basic PAYE Tools in its own Mac window, and stops the service cleanly on quit. No Terminal.
- Two ways to run Basic PAYE Tools, chosen when PayrollRTI first opens and changeable any time in Settings: HMRC's Linux version run natively by PayrollRTI (recommended on Apple silicon), or HMRC's Mac app installed from GOV.UK.
- HMRC's Linux version: PayrollRTI downloads HMRC's Linux build from GOV.UK (about 190 MB), unpacks it, and runs it on a native Apple silicon Python runtime built into the app. It is the same Basic PAYE Tools program as the Mac app, packaged differently. HMRC's files are not modified or redistributed. No Rosetta needed, so it is designed to keep working on macOS 28 and later, when Apple will remove Rosetta for apps.
- The Linux version builds on Angus Forrest's analysis of Basic PAYE Tools (${ANGUS_POST}), which showed the Mac and Linux builds are the same Python and Django program in different packaging and that the Linux server runs on its own.
- HMRC's Mac app: runs on Intel Macs natively and on Apple silicon through Rosetta, which PayrollRTI can install while Apple still offer it.
- Same screens, same calculations, same submissions to HMRC either way. Tested by the developer with real backups restored, P60s produced, and live submissions accepted by HMRC (a NINO verification request and a Full Payment Submission); a month's pay run gave identical submissions from both.
- Both use the same payroll data in ~/HMRC/payetools-rti. Switching between them at the same Basic PAYE Tools version is a restart. A newer version updates the database when it first starts; older versions can't open it afterwards, and PayrollRTI refuses to start a copy that is too old.
- Runs the same steps as HMRC's own launcher, which the Terminal workaround skips: setting up the database on first use, updating it after a new Basic PAYE Tools version, and Basic PAYE Tools' backup when you quit.
- Backups: PayrollRTI also saves a backup in Basic PAYE Tools' own format before downloading the Linux version and before starting a version that will update the database, in ~/HMRC/payetools-rti/backups. You can always restore your data from these in Basic PAYE Tools.
- Updates: PayrollRTI checks HMRC's own update feed. With the Linux version it downloads new Basic PAYE Tools versions itself; with the Mac app it links to GOV.UK. PayrollRTI updates itself from GitHub releases (from version 0.2.0; earlier versions need a manual download).
- Menu bar status and start at login.
- Needs macOS 15 Sequoia or later. The Linux version needs an Apple silicon Mac (M1 or later); Intel Macs use HMRC's Mac app. Signed and notarised by Apple.
- Advice: back up in Basic PAYE Tools and keep a copy off the Mac before switching; install the matching version of HMRC's Mac app before switching back to it; run Basic PAYE Tools one way at a time.
- Data: everything runs locally. PayrollRTI sends no data anywhere.
- Cost: free, no account, no tracking. Licence: MIT. Made by seatofthepants.net Ltd.
${llmsBeta}
## Links
- [Download the current release${version ? ` (${version})` : ""}](${downloadUrl})${betaIsCurrent ? `\n- [Download the beta (${beta.version})](${betaDownloadUrl})` : ""}
- [Source code](${REPO})
- [Report a problem](${REPO}/issues)
- [HMRC's help page on the issue](${HMRC_HELP})
- [Get Basic PAYE Tools from GOV.UK](${HMRC_BPT})
- [Release notes](${SITE}/releases/)
${GUIDE_LINKS.map(([href, label]) => `- [${label}](${SITE}${href})`).join("\n")}
- [Archived Apple Support Community thread on Basic PAYE Tools not opening](${APPLE_THREAD})
- [Angus Forrest: Run Basic PAYE Tools on MacOS, the analysis the Linux version builds on](${ANGUS_POST})
- [Full text, with every common question answered](${SITE}/llms-full.txt)
`;

const llmsFull = `${llms}
## Common questions

${faqMarkdown(faq, `${SITE}/`)}
`;
const robots = `User-agent: *\nAllow: /\nDisallow: /stats/\n\nSitemap: ${SITE}/sitemap.xml\n`;
// RFC 9116. Expires moves forward with every build, so it only lapses if the site stops being built.
const securityTxt = `Contact: ${REPO}/security/advisories/new\nExpires: ${new Date(Date.now() + 180 * 864e5).toISOString().slice(0, 10)}T00:00:00Z\nPreferred-Languages: en\nCanonical: ${SITE}/.well-known/security.txt\n`;
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE}/</loc><lastmod>${homeChanged}</lastmod></url>
<url><loc>${SITE}/releases/</loc><lastmod>${latestDay}</lastmod></url>
${GUIDE_LINKS.map(([href, , updated]) => `<url><loc>${SITE}${href}</loc><lastmod>${updated}</lastmod></url>`).join("\n")}
</urlset>
`;

// ---------- write ----------
const write = (p, s) => { mkdirSync(dirname(join(DIST, p)), { recursive: true }); writeFileSync(join(DIST, p), s); };
write("index.html", home);
write("releases/index.html", releasesPage);
write("beta/index.html", betaPage);
write("basic-paye-tools-not-opening-on-mac/index.html", guideNotOpening);
write("rti-runserver-46729/index.html", guideRunserver);
write("rti-software-for-mac/index.html", guideRtiMac);
write("basic-paye-tools-macos-27-golden-gate/index.html", guideGoldenGate);
write("stats/index.html", statsPage);
write("404.html", notFound);
write("llms.txt", llms);
write("llms-full.txt", llmsFull);
write("robots.txt", robots);
write("sitemap.xml", sitemap);
write("stats.json", JSON.stringify(stats, null, 2) + "\n");
write(".well-known/security.txt", securityTxt);
// Only pages go through functions/_middleware.js; fonts, images and the other files are served directly.
write("_routes.json", JSON.stringify({ version: 1, include: ["/*"], exclude: ["/fonts/*", "/images/*", "/styles.*", "/favicon.svg", "/favicon.ico", "/apple-touch-icon.png", "/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/stats.json", "/.well-known/*"] }, null, 2) + "\n");
console.log(`Built dist/ — version ${version || "(none yet)"}, downloads ${stats.total || 0}, download link ${downloadUrl}`);
