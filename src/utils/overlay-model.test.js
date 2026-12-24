import { describe, it } from "node:test";
import assert from "node:assert";
import { argbToCss, overlayModel } from "./overlay-model.js";

describe("overlayModel", () => {
  it("names the provider and its sign-in site, never a raw id", () => {
    const model = overlayModel({
      providerName: "Reclaim Protocol: Steam User Inventory",
      logoUrl: "https://cdn.example/steam.png",
      loginUrl: "https://steamcommunity.com/",
    });
    assert.equal(model.title, "Reclaim Protocol: Steam User Inventory");
    assert.equal(model.logoUrl, "https://cdn.example/steam.png");
    assert.equal(model.steps, undefined, "the overlay shows no steps list");
    assert.equal(model.stages.gettingStarted.subtitle, "Sign in to steamcommunity.com.");
    assert.ok(!JSON.stringify(model).includes("Dashboard"));
  });

  it("falls back to the site when the provider has no display name", () => {
    const model = overlayModel({ loginUrl: "https://www.example.org/login" });
    assert.equal(model.title, "Verify your example.org account");
  });

  it("drops a logo that is not https", () => {
    assert.equal(overlayModel({ logoUrl: "javascript:alert(1)" }).logoUrl, "");
  });

  it("reads light colours from clientTheme.theme, Builder's default theme key", () => {
    const { palette } = overlayModel({
      theme: {
        clientTheme: {
          themeMode: "light",
          theme: {
            cardColor: 0xffffffff,
            onCardColor: 0xff0e1a1b,
            colorScheme: { themeColor: 0xff1f3a31 },
            sessionChipSurfaceColor: 0xffeef2f4,
            sessionChipOnSurfaceColor: 0xb30e1a1b,
          },
        },
      },
    });
    assert.equal(palette.accent, "rgba(31,58,49,1)");
    assert.equal(palette.text, "rgba(14,26,27,1)");
    assert.equal(palette.chip, "rgba(238,242,244,1)");
  });

  it("falls back to clientTheme.theme in dark mode without a darkTheme", () => {
    const { palette } = overlayModel({
      theme: {
        clientTheme: { themeMode: "dark", theme: { colorScheme: { themeColor: 0xff1f3a31 } } },
      },
    });
    assert.equal(palette.mode, "dark");
    assert.equal(palette.accent, "rgba(31,58,49,1)");
  });

  it("takes stage copy and colours from the session theme", () => {
    const model = overlayModel({
      providerName: "Steam",
      loginUrl: "https://steamcommunity.com/",
      theme: {
        clientTheme: {
          themeMode: "dark",
          darkTheme: {
            cardColor: 0xff11131c,
            onCardColor: 0xffeeeeee,
            colorScheme: { themeColor: 0xffc8a24e },
          },
          portalInfo: {
            verificationReviewInfo: {
              gettingStarted: {
                title: "Enter the vault",
                subtitle: "Sign in where your relics are kept.",
              },
              validationComplete: { title: "The oath is sealed" },
            },
          },
        },
      },
    });
    assert.deepEqual(model.stages.gettingStarted, {
      title: "Enter the vault",
      subtitle: "Sign in where your relics are kept.",
    });
    assert.deepEqual(model.stages.complete, {
      title: "The oath is sealed",
      subtitle: "You can close this tab.",
    });
    assert.equal(model.palette.mode, "dark");
    assert.equal(model.palette.panel, "rgba(17,19,28,1)");
    assert.equal(model.palette.accent, "rgba(200,162,78,1)");
    assert.equal(model.palette.muted, "rgba(238,238,238,0.6)");
    // Unset theme colours keep Builder's dark tokens.
    assert.equal(model.palette.success, "#9BE38A");
  });

  it("uses Builder's light tokens without a theme", () => {
    const { palette } = overlayModel({});
    assert.equal(palette.mode, "light");
    assert.equal(palette.accent, "#0000EE");
  });
});

describe("argbToCss", () => {
  it("converts 0xAARRGGBB and rejects other values", () => {
    assert.equal(argbToCss(0x80ff0000), "rgba(255,0,0,0.502)");
    assert.equal(argbToCss("red"), null);
    assert.equal(argbToCss(-1), null);
  });
});
