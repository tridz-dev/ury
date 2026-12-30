import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import Header from "./Header.vue";
import { productionScopeKey } from "../composables/productionScope";

describe("header refresh on the kitchen screen", () => {
  it("asks for the tickets again instead of reloading the page", async () => {
    global.fetch = vi.fn().mockResolvedValue({ json: async () => ({}) });
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ reload });
    const asked = vi.fn();
    window.addEventListener("mosaic:refresh", asked);
    const wrapper = mount(Header, {
      global: {
        stubs: { RouterLink: true },
        mocks: { $route: { name: "KOT", params: { production: "Grill" } } },
        provide: { [productionScopeKey]: { companies: [], branches: [] } },
      },
    });

    await wrapper.find('[data-testid="refresh"]').trigger("click");

    expect(asked).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(wrapper.find("h1").text()).toBe("Grill");
    wrapper.unmount();
  });
});
