import { expect, test, type Page } from "@playwright/test";
import type { DataAssetRecord, DataAssetRegistrationInput } from "../../src/data-catalog.js";

const longName = "A very long user asset name with an_unbroken_product_identifier_that_must_remain_readable_in_the_catalog";

function asset(id: string, name: string, kind: DataAssetRecord["kind"] = "catalog"): DataAssetRecord {
  return {
    id, name, kind, description: `Real description for ${id}`, product: `${id}-product`,
    modalities: [], access: { connector: "local", uri: `file:///catalog/${id}`, format: "csv" },
    status: "ready", projectState: "deliverable", projectStates: ["deliverable"],
    footprintIds: [], origin: "user", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
}

async function mockCatalog(page: Page) {
  const state = {
    assets: [asset("hud-first", longName), asset("hud-second", "Second image asset", "image")],
    updates: [] as DataAssetRegistrationInput[],
    deletes: [] as string[],
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path === "/api/data-assets") return reply({ assets: state.assets });
    const record = state.assets.find((candidate) => path === `/api/data-assets/${candidate.id}`);
    if (record && request.method() === "PUT") {
      const input = request.postDataJSON() as DataAssetRegistrationInput;
      state.updates.push(input);
      Object.assign(record, input);
      return reply({ asset: record });
    }
    if (record && request.method() === "DELETE") {
      state.deletes.push(record.id);
      state.assets = state.assets.filter((candidate) => candidate !== record);
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/surveys" || path === "/api/public-surveys") return reply({ surveys: [], records: [] });
    if (path === "/api/survey-identities") return reply({ identities: [] });
    if (path === "/api/data-assets/status") return reply({ statuses: [] });
    if (path === "/api/connectors") return reply({ connectors: [] });
    if (path === "/api/tags") return reply({ tags: [] });
    if (path === "/api/data-statistics") return reply({ assets: [] });
    if (path === "/api/capabilities") return reply({ metadataStore: { engine: "fixture" } });
    if (path === "/api/survey-footprints") return reply({ schemaVersion: 1, generatedAt: "2026-01-01T00:00:00Z", coordinateFrame: "ICRS", nside: 16, footprints: [] });
    if (path === "/api/resource-packages/config") return reply({ config: { available: true, catalogUrl: "https://fixture.invalid/catalog.json" } });
    if (path === "/api/resource-packages") return reply({ packages: [] });
    if (path === "/api/user-mocs") return reply({ artifacts: [] });
    if (path === "/api/coverage-downloads") return reply({ jobs: [] });
    if (path === "/api/sky/coverage") return reply({ status: "ready", nside: 16, pixels: [], layers: [], byAsset: [] });
    if (path === "/api/connector-ingest-runs") return reply({ runs: [] });
    if (path === "/api/agent/workspace-sessions") return reply({ sessions: [] });
    return route.fulfill({ status: 404, json: { error: `No catalog fixture for ${path}` } });
  });
  return state;
}

async function openCatalog(page: Page) {
  await page.goto("/?mode=catalog");
  await expect(page.locator("#catalog-asset-list .catalog-row")).toHaveCount(2);
  await expect(page.locator(".workspace-shell")).toHaveClass(/catalog-mode/);
}

for (const width of [1440, 390]) {
  test(`catalog details are explicit and restore fresh row focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockCatalog(page);
    await openCatalog(page);
    const shell = page.locator(".workspace-shell");
    const panel = page.locator("#inspector-panel");
    const row = page.locator('[data-asset-id="hud-first"]');
    await expect(shell).not.toHaveClass(/catalog-detail-open/);
    await expect(panel).toBeHidden();
    await expect(row.locator(".catalog-row-name")).toHaveAttribute("title", longName);
    await expect(row.locator(":scope > span")).toHaveCount(3);

    await row.click();
    await expect(shell).toHaveClass(/catalog-detail-open/);
    await expect(panel).toBeVisible();
    await expect(page.locator("#inspector-content h2")).toHaveText(longName);
    await expect(page.locator(".catalog-detail-copy")).toHaveText("Real description for hud-first");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    if (width <= 1040) await expect(panel).toHaveClass(/mobile-open/);

    await page.locator("#inspector-close").click();
    await expect(shell).not.toHaveClass(/catalog-detail-open/);
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await row.press("Enter");
    await expect(shell).toHaveClass(/catalog-detail-open/);
    await page.keyboard.press("Escape");
    await expect(shell).not.toHaveClass(/catalog-detail-open/);
    await expect(row).toBeFocused();
    await expect(panel).not.toHaveClass(/mobile-open/);
  });
}

test("filtering, context editing, saving and deletion never substitute another detail", async ({ page }) => {
  const state = await mockCatalog(page);
  await openCatalog(page);
  const shell = page.locator(".workspace-shell");
  const row = page.locator('[data-asset-id="hud-first"]');
  await row.click();
  await page.locator("#catalog-search").fill("Second image");
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await expect(page.locator("#catalog-search")).toBeFocused();
  await expect(page.locator("#catalog-asset-list .catalog-row")).toHaveCount(1);
  await page.locator("#catalog-search").fill("no-matching-asset");
  await expect(page.locator("#catalog-empty")).toBeVisible();
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await page.locator("#catalog-search").fill("");
  await expect(shell).not.toHaveClass(/catalog-detail-open/);

  await row.click({ button: "right" });
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await page.getByRole("menuitem", { name: "编辑基本信息", exact: true }).click();
  await expect(shell).toHaveClass(/catalog-detail-open/);
  const editor = page.locator("#inspector-content .detail-editor");
  await expect(editor.locator('[name="name"]')).toHaveValue(longName);
  await editor.locator("[data-cancel]").click();
  await expect(editor).toHaveCount(0);
  await page.locator("#inspector-content").getByRole("button", { name: "编辑基本信息", exact: true }).click();
  await editor.locator('[name="name"]').fill("Updated fixture asset");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => state.updates.length).toBe(1);
  await expect(page.locator("#inspector-content h2")).toHaveText("Updated fixture asset");
  await expect(shell).toHaveClass(/catalog-detail-open/);
  await page.locator("#inspector-close").click();
  await expect(row).toBeFocused();
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await row.click();
  await page.locator(".catalog-inspector-actions").getByRole("button", { name: "删除数据资产", exact: true }).click();
  await expect.poll(() => state.deletes).toEqual(["hud-first"]);
  await expect(page.locator("#catalog-asset-list .catalog-row")).toHaveCount(1);
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await expect(page.locator('[data-asset-id="hud-second"]')).not.toHaveAttribute("aria-expanded", "true");
});

test("native create dialog owns Escape and mode switches clean only catalog state", async ({ page }) => {
  await mockCatalog(page);
  await openCatalog(page);
  const shell = page.locator(".workspace-shell");
  const row = page.locator('[data-asset-id="hud-first"]');
  await row.click();
  // The fixed drawer may overlap this action; keyboard activation still opens
  // the real registration dialog above it and exercises native Escape handling.
  await page.locator("#catalog-new").press("Enter");
  const dialog = page.locator("#catalog-create-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(shell).toHaveClass(/catalog-detail-open/);
  await page.keyboard.press("Escape");
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await expect(row).toBeFocused();

  await row.click();
  await page.locator('[data-mode="packages"]').click();
  await expect(shell).not.toHaveClass(/catalog-mode|catalog-detail-open/);
  await expect(page.locator("#inspector-panel")).not.toHaveClass(/mobile-open/);
  await expect(page.locator("#inspector-content")).not.toHaveClass(/catalog-inspector-content/);
  await page.locator('[data-mode="catalog"]').click();
  await expect(shell).toHaveClass(/catalog-mode/);
  await expect(shell).not.toHaveClass(/catalog-detail-open/);
  await expect(row).toHaveClass(/selected/);
});
