// Mirrors official outbreak sources into data/sources/ so the scheduled
// Outbreak Watch tasks can read them from the repository.
// Runs in GitHub Actions (open internet). Node 20+, no dependencies.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const OUT = "data/sources";
const WHO_API =
  "https://www.who.int/api/news/diseaseoutbreaknews" +
  "?$top=40&$orderby=PublicationDateAndTime%20desc";
const WHO_ITEM_BASE = "https://www.who.int/emergencies/disease-outbreak-news/item";
const KEEP_DAYS = 60;

const strip = (html) =>
  String(html || "")
    .replace(/<(br|\/p|\/li|\/h\d|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;|&mdash;/g, "-")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

async function getJson(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "OutbreakWatch-source-mirror (+https://outbreak-watch.github.io)",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
  throw lastErr;
}

async function whoDon() {
  const data = await getJson(WHO_API);
  const rows = Array.isArray(data.value) ? data.value : [];
  if (!rows.length) throw new Error("WHO API returned no items");
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  const items = rows
    .map((r) => {
      const path = String(r.ItemDefaultUrl || "");
      return {
        donId: r.DonId || null,
        title: strip(r.OverrideTitle || r.Title),
        published: r.PublicationDateAndTime || r.PublicationDate || null,
        lastModified: r.LastModified || null,
        url: path.startsWith("/") ? WHO_ITEM_BASE + path : null,
        summary: strip(r.Summary),
        overview: strip(r.Overview),
        epidemiology: strip(r.Epidemiology),
        assessment: strip(r.Assessment),
        response: strip(r.Response),
        advice: strip(r.Advice),
      };
    })
    .filter((i) => !i.published || Date.parse(i.published) >= cutoff);
  return {
    source: "WHO Disease Outbreak News (official WHO API)",
    api: WHO_API,
    index: "https://www.who.int/emergencies/disease-outbreak-news",
    note: "Plain-text mirror of WHO items for checking only. Cite the item url, not this file.",
    items,
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const status = { fetchedAt: new Date().toISOString(), sources: {} };
  try {
    const don = await whoDon();
    await writeFile(`${OUT}/who-don.json`, JSON.stringify(don, null, 1) + "\n");
    status.sources.who_don = {
      ok: true,
      items: don.items.length,
      newest: don.items[0]?.published || null,
      newestTitle: don.items[0]?.title || null,
    };
  } catch (e) {
    // Keep the previous who-don.json; record the failure so tasks notice.
    status.sources.who_don = { ok: false, error: String(e && e.message ? e.message : e) };
    try {
      const prev = JSON.parse(await readFile(`${OUT}/status.json`, "utf8"));
      status.sources.who_don.lastGoodFetch =
        prev.sources?.who_don?.ok ? prev.fetchedAt : prev.sources?.who_don?.lastGoodFetch || null;
    } catch {}
  }
  await writeFile(`${OUT}/status.json`, JSON.stringify(status, null, 1) + "\n");
  console.log(JSON.stringify(status));
}

main();
