// Counts where visitors come from, so we can tell whether people find the site through
// a search engine, a forum thread or a link someone sent them. See "Referrer counts" in README.md.
//
// For each page view that starts a visit, one row goes to Workers Analytics Engine holding the name
// of the site the visitor came from (never the full address) and the page they landed on.
// Nothing else is kept: no IP address, no user agent, no cookie, nothing that identifies a person.
// The page itself is served untouched, straight from the static files.

const BOTS = /bot|crawl|spider|slurp|curl|wget|python|go-http|headless|preview|monitor|uptime|scan|axios|okhttp|java\/|libwww|facebookexternalhit|whatsapp|lighthouse|pingdom|feed|http-client|node-fetch|undici/i;

// Checked in order, so the assistants come before the search engines that share a domain with them.
const NAMED = [
  [/(^|\.)(chatgpt\.com|chat\.openai\.com)$/, "ChatGPT"],
  [/(^|\.)perplexity\.ai$/, "Perplexity"],
  [/(^|\.)claude\.ai$/, "Claude"],
  [/(^|\.)gemini\.google\.com$/, "Gemini"],
  [/(^|\.)copilot\.microsoft\.com$/, "Copilot"],
  [/(^|\.)google\.[a-z.]+$|^com\.google\.android\./, "Google"],
  [/(^|\.)bing\.com$/, "Bing"],
  [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"],
  [/(^|\.)yahoo\.[a-z.]+$/, "Yahoo"],
  [/(^|\.)ecosia\.org$/, "Ecosia"],
  [/(^|\.)search\.brave\.com$/, "Brave Search"],
  [/(^|\.)startpage\.com$/, "Startpage"],
  [/(^|\.)kagi\.com$/, "Kagi"],
  [/(^|\.)qwant\.com$/, "Qwant"],
];

// With no referring address, the browser's Sec-Fetch-Site header still says how the visit began:
// "none" for a typed address, a bookmark or a link opened from an app, and "cross-site" for a link
// on another website that chose not to say where it was.
export const DIRECT = "Direct or from an app";
export const HIDDEN = "Another site that hides its address";

// The site a visit came from, or null when the page view is not the start of a visit.
export function sourceOf(referer, ownHost, fetchSite) {
  const unnamed = fetchSite === "none" ? DIRECT : fetchSite === "cross-site" ? HIDDEN : null;
  if (!referer) return unnamed; // null here: no referrer but arriving from our own pages
  let host;
  try { host = new URL(referer).hostname.toLowerCase().replace(/^www\./, ""); } catch { return unnamed; }
  if (!host || !/^[a-z0-9.-]{1,80}$/.test(host)) return unnamed;
  if (host === ownHost.replace(/^www\./, "")) return null; // moving between our own pages
  for (const [pattern, name] of NAMED) if (pattern.test(host)) return name;
  return host;
}

export function shouldCount(request, response) {
  if (request.method !== "GET" || response.status !== 200) return false;
  if (!(response.headers.get("content-type") || "").includes("text/html")) return false;
  const agent = request.headers.get("user-agent") || "";
  if (!agent || BOTS.test(agent)) return false;
  if (/prefetch|prerender/i.test(request.headers.get("sec-purpose") || request.headers.get("purpose") || "")) return false;
  // Every current browser sends these two headers when a person opens a page. Scripts and most
  // bots that only borrow a browser's name don't, which is what keeps them out of the counts.
  return request.headers.get("sec-fetch-dest") === "document" && request.headers.get("sec-fetch-mode") === "navigate";
}

export async function onRequest(context) {
  const response = await context.next();
  try {
    const { request, env } = context;
    if (env.REFERRERS && shouldCount(request, response)) {
      const url = new URL(request.url);
      const source = sourceOf(request.headers.get("referer"), url.hostname.toLowerCase(), request.headers.get("sec-fetch-site"));
      if (source) env.REFERRERS.writeDataPoint({ blobs: [source, url.pathname.slice(0, 120)], doubles: [1], indexes: [source] });
    }
  } catch {
    // Counting must never get in the way of serving the page.
  }
  return response;
}
