import { describe, expect, it } from "vitest";
import { buildIssues, crawlTask, pageIssues, parseBrokenLinks, parseLighthouse, parsePages, parseSummary } from "@/lib/site-audit";

const summary = {
  crawl_progress: "finished",
  crawl_status: { max_crawl_pages: 250, pages_in_queue: 0, pages_crawled: 42, crawl_stop_reason: "empty_queue" },
  domain_info: { name: "gatewayroofingstl.com", cms: "WordPress 6.6", server: "nginx", checks: { sitemap: true, robots_txt: true, ssl: true, test_https_redirect: true, test_www_redirect: false },
    ssl_info: { valid_certificate: true, certificate_expiration_date: "2027-02-01 00:00:00 +00:00" } },
  page_metrics: { onpage_score: 87.456, broken_links: 3, broken_resources: 1, duplicate_title: 4, duplicate_description: 0, duplicate_content: 0, redirect_loop: 0, non_indexable: 2, links_internal: 900, links_external: 40,
    checks: { no_description: 5, no_h1_tag: 2, is_https: 42, title_too_long: 7, canonical: 40, is_4xx_code: 1, is_broken: 1, high_loading_time: 0 } },
};
const pagesResult = { items: [
  { url: "https://gatewayroofingstl.com/old", status_code: 404, onpage_score: 20.4, meta: { title: null }, page_timing: { duration_time: 120 },
    checks: { is_broken: true, is_4xx_code: true, no_title: false, is_https: true, canonical: false }, duplicate_title: false, broken_links: false },
  { url: "https://gatewayroofingstl.com/services", status_code: 200, onpage_score: 80, meta: { title: "Services" }, page_timing: { duration_time: 900 },
    checks: { no_description: true, title_too_long: true, is_https: true }, duplicate_title: true, broken_links: true },
] };

describe("site audit parsers", () => {
  it("reads the crawl summary", () => {
    const { finished, summary: s } = parseSummary(summary);
    expect(finished).toBe(true);
    expect(s.score).toBe(87.5);
    expect(s.pagesCrawled).toBe(42);
    expect(s.brokenLinks).toBe(3);
    expect(s.domainChecks).toMatchObject({ sitemap: true, test_www_redirect: false });
    expect(s.ssl.valid).toBe(true);
    expect(parseSummary({ crawl_progress: "in_progress" }).finished).toBe(false);
  });

  it("lists only real problems on a page, keeping the specific error code", () => {
    expect(pageIssues(pagesResult.items[0])).toEqual(["is_4xx_code"]);
    expect(pageIssues(pagesResult.items[1]).sort()).toEqual(["broken_links", "duplicate_title", "no_description", "title_too_long"]);
  });

  it("builds site-wide issues, worst first, with example URLs", () => {
    const pages = parsePages(pagesResult);
    expect(pages[0]).toMatchObject({ status: 404, score: 20, loadMs: 120 });
    const issues = buildIssues(summary, pages);
    expect(issues[0].severity).toBe("high");
    const byKey = Object.fromEntries(issues.map((i) => [i.check, i]));
    expect(byKey.no_description.count).toBe(5);
    expect(byKey.no_description.urls).toEqual(["https://gatewayroofingstl.com/services"]);
    expect(byKey.duplicate_title.count).toBe(4);
    expect(byKey.broken_links.count).toBe(1);
    expect(byKey.is_broken).toBeUndefined(); // folded into is_4xx_code
    expect(byKey.is_https).toBeUndefined(); // not a problem
    expect(byKey.high_loading_time).toBeUndefined(); // zero
  });

  it("reads broken links and Lighthouse scores", () => {
    expect(parseBrokenLinks({ items: [{ link_from: "https://a.com/x", link_to: "https://a.com/gone", page_to_status_code: 404, type: "anchor" }] }))
      .toEqual([{ from: "https://a.com/x", to: "https://a.com/gone", status: 404, type: "anchor" }]);
    const lh = parseLighthouse({ categories: { performance: { score: 0.43 }, seo: { score: 0.92 }, "best-practices": { score: 1 } },
      audits: { "largest-contentful-paint": { numericValue: 4210.6 }, "cumulative-layout-shift": { numericValue: 0.0812 }, "total-blocking-time": { numericValue: 350 } } }, "https://a.com/");
    expect(lh).toMatchObject({ performance: 43, seo: 92, bestPractices: 100, accessibility: null, lcpMs: 4211, cls: 0.081, tbtMs: 350 });
  });

  it("builds a crawl task with the pingback", () => {
    expect(crawlTask("a.com", 250, "https://m.test/p", "t")).toMatchObject({ target: "a.com", max_crawl_pages: 250, load_resources: true, pingback_url: "https://m.test/p" });
  });
});
