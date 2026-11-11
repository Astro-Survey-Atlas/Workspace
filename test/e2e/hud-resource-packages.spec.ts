import { expect, test, type Page } from "@playwright/test";
import type { PublicResourcePackage } from "../../src/resource-packages.js";

function pkg(id: string, name: string, over: Partial<PublicResourcePackage> = {}): PublicResourcePackage {
  return {
    id, name, description: `Fixture description for ${id}`, surveyId: id,
    modalities: ["image"], wavelengths: ["optical"], productTypes: ["coadd"],
    facilities: ["Fixture"], coverageAuthorities: ["fixture-authority"], accessModes: ["public"],
    releases: [`${id}-r1`, `${id}-r2`], releaseLabels: {}, sources: [],
    version: "1.0.0", archiveUrl: "https://fixture.invalid/a.tar", sizeBytes: 2 * 1024 * 1024,
    sha256: "0".repeat(64), updatedAt: "2026-01-01T00:00:00Z", hidden: false, deprecated: false, replacedBy: [],
    activeReleaseIds: [], availableReleaseIds: [], active: false, status: "not_installed",
    ...over,
  };
}

async function mockPackages(page: Page) {
  const records = [
    pkg("alpha", "Alpha Survey", { installedVersion: "1.0.0", activeReleaseIds: ["alpha-r1"], availableReleaseIds: ["alpha-r1", "alpha-r2"], active: true, status: "active" }),
    pkg("beta", "Beta Survey", { installedVersion: "1.0.0", availableReleaseIds: ["beta-r1", "beta-r2"], status: "installed", wavelengths: ["radio"] }),
    pkg("gamma", "Gamma Survey"),
  ];
  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json: unknown) => route.fulfill({ json });
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${path}`);
      return route.fulfill({ status: 409, json: { error: "mutation blocked by fixture" } });
    }
    if (path === "/api/resource-packages") return reply({ packages: records });
    if (path === "/api/resource-packages/config") return reply({ config: { available: true, catalogUrl: "https://fixture.invalid/catalog.json" } });
    if (path === "/api/resource-packages/jobs") return reply({ jobs: [] });
    if (path === "/api/data-assets") return reply({ assets: [] });
    if (path === "/api/surveys" || path === "/api/public-surveys") return reply({ surveys: [], records: [] });
    if (path === "/api/survey-identities") return reply({ identities: [] });
    if (path === "/api/data-assets/status") return reply({ statuses: [] });
    if (path === "/api/connectors") return reply({ connectors: [] });
    if (path === "/api/tags") return reply({ tags: [] });
    if (path === "/api/data-statistics") return reply({ assets: [] });
    if (path === "/api/capabilities") return reply({ metadataStore: { engine: "fixture" } });
    if (path === "/api/survey-footprints") return reply({ schemaVersion: 1, generatedAt: "2026-01-01T00:00:00Z", coordinateFrame: "ICRS", nside: 16, footprints: [] });
    if (path === "/api/user-mocs") return reply({ artifacts: [] });
    if (path === "/api/coverage-downloads") return reply({ jobs: [] });
    if (path === "/api/sky/coverage") return reply({ status: "ready", nside: 16, pixels: [], layers: [], byAsset: [] });
    if (path === "/api/connector-ingest-runs") return reply({ runs: [] });
    if (path === "/api/agent/workspace-sessions") return reply({ sessions: [] });
    return route.fulfill({ status: 404, json: { error: `No packages fixture for ${path}` } });
  });
  return { records, writes };
}

const rows = (page: Page) => page.locator("#resource-package-list .resource-package-row");
const box = (page: Page, name: string) => page.getByLabel(`选择${name}的全部发布版本`);

test("state filters show real counts and intersect with search without touching the selection", async ({ page }) => {
  const { writes } = await mockPackages(page);
  await page.goto("/?mode=packages");
  await expect(rows(page)).toHaveCount(3);

  const state = (value: string) => page.locator(`[data-resource-state="${value}"]`);
  await expect(state("all").locator("output")).toHaveText("3");
  await expect(state("installed").locator("output")).toHaveText("2");
  await expect(state("active").locator("output")).toHaveText("1");
  await expect(state("update_available").locator("output")).toHaveText("0");
  // No failed jobs: the filter is inert rather than offering an empty list.
  await expect(state("failed")).toBeDisabled();

  // Select an uninstalled package, then change filters; the draft must survive.
  await box(page, "Gamma Survey").check();
  await expect(box(page, "Gamma Survey")).toBeChecked();

  await state("installed").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator("#resource-package-visible-count")).toContainText("2 / 3");

  await page.locator("#resource-package-search").fill("beta");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Beta Survey");

  await page.locator("#resource-package-search").fill("");
  await state("all").click();
  await expect(rows(page)).toHaveCount(3);
  await expect(box(page, "Gamma Survey")).toBeChecked();
  // Alpha applies one of its two releases, so its box stays partially selected.
  expect(await box(page, "Alpha Survey").evaluate((el: HTMLInputElement) => el.indeterminate)).toBe(true);

  // A dimension chip combines with the state filter by intersection.
  await page.locator('.resource-filter-chip[data-filter-kind="wavelengths"]', { hasText: "radio" }).click();
  await expect(rows(page)).toHaveCount(1);
  await state("active").click();
  await expect(rows(page)).toHaveCount(0);
  await state("all").click();
  await page.locator("#resource-package-filter-clear").click();
  await expect(rows(page)).toHaveCount(3);
  await expect(box(page, "Gamma Survey")).toBeChecked();

  // The Agent dock opens its own session on load; only package mutations matter here.
  expect(writes.filter((write) => write.includes("/api/resource-packages"))).toEqual([]);
});
