import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FamilyAccess } from "../src/components/models/FamilyBlock";
import type { FamilyView } from "../src/lib/families";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

type Family = Pick<FamilyView, "licence" | "access" | "original_access">;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
});

function show(family: Family): HTMLDivElement {
  const host = document.createElement("div");
  root = createRoot(host);
  act(() => root?.render(createElement("ul", null, createElement(FamilyAccess, { family }))));
  return host;
}

function rows(host: HTMLDivElement) {
  return Array.from(host.querySelectorAll("li"), (row) => row.textContent);
}

const licence = { name: "Apache-2.0", url: null };

describe("family licence and weight access", () => {
  it("shows an access request for original weights when the downloadable files are open", () => {
    const host = show({ licence, access: "open", original_access: "on_request" });
    expect(rows(host)).toEqual(["Apache-2.0", "models.families.open", "models.families.originalOnRequest"]);
  });

  it("shows open access for original weights when downloading the files requires a request", () => {
    const host = show({ licence, access: "on_request", original_access: "open" });
    expect(rows(host)).toEqual(["Apache-2.0", "models.families.onRequest", "models.families.originalOpen"]);
  });

  it.each([
    { access: "open", original_access: "open", key: "models.families.open" },
    { access: "on_request", original_access: "on_request", key: "models.families.onRequest" },
    { access: "open", original_access: null, key: "models.families.open" },
  ] as const)("omits the original-weight row for $access and $original_access", ({ access, original_access, key }) => {
    expect(rows(show({ licence, access, original_access }))).toEqual(["Apache-2.0", key]);
  });

  it("shows an unknown licence without a link", () => {
    const host = show({ licence: { name: null, url: null }, access: "open", original_access: null });
    expect(rows(host)).toEqual(["models.families.licenceUnknown", "models.families.open"]);
    expect(host.querySelector("a")).toBeNull();
  });

  it("links to the stated licence with the existing accessible external control", () => {
    const url = "https://www.apache.org/licenses/LICENSE-2.0";
    const host = show({ licence: { ...licence, url }, access: "open", original_access: null });
    const link = host.querySelector("li a");
    expect(rows(host)[0]).toBe("Apache-2.0");
    expect(link?.getAttribute("href")).toBe(url);
    expect(link?.getAttribute("aria-label")).toBe("models.families.licenceOpen");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
