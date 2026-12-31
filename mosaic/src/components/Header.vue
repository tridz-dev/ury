<template>
  <header class="sticky top-0 z-40 bg-[var(--panel)] min-h-touch px-2 md:px-4 flex flex-wrap gap-2 justify-between items-center border-b border-[var(--hair)]">
    <router-link
      to="/"
      data-testid="home"
      :aria-label="__('Home Page')"
      class="flex min-h-touch items-center cursor-pointer"
      :class="{ 'min-w-touch justify-center': $route.name === 'KOT' }"
    >
      <svg v-if="$route.name === 'KOT'" class="w-8 h-8 text-[var(--t1)] rtl:rotate-180" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
      <img v-else :src="imagePath" :alt="__('Logo')" class="h-8 w-auto me-2">
    </router-link>
    <h1 v-if="$route.name === 'KOT'" class="min-w-0 flex-1 truncate text-kds-note font-bold text-[var(--t1)]"><bdi>{{ $route.params.production }}</bdi></h1>
    <div class="flex items-center gap-4">
      <div v-if="$route.name === 'KOT'" class="flex items-center gap-4 text-kds-small font-semibold text-[var(--t1)]">
        <button
          v-if="status.hidden"
          type="button"
          data-testid="more-orders"
          class="min-h-touch rounded-lg bg-[var(--t1)] px-4 text-start text-[var(--panel)]"
          @click="showMore"
        >
          <span class="block font-bold">{{ __("More orders: {0}", status.hidden) }}</span>
          <span v-if="status.lateHidden" class="block">{{ __("Late: {0}", status.lateHidden) }}</span>
        </button>
        <span v-else-if="status.orders !== null" data-testid="order-count">{{ __("Orders: {0}", status.orders) }}</span>
        <span v-if="status.state" data-testid="connection-state" class="flex items-center gap-2" :class="{ 'text-[var(--rd)]': status.state === 'lost', 'text-[var(--am)]': status.state === 'off' }">
          <span class="h-4 w-4 rounded-full" :class="{ 'bg-[var(--gr)]': status.state === 'live', 'bg-[var(--am)]': status.state === 'off', 'bg-[var(--rd)]': status.state === 'lost' }"></span>
          {{ status.state === "live" ? __("Live") : status.state === "off" ? __("Updates off") : __("Offline") }}
        </span>
        <span data-testid="clock" class="hidden text-kds-note font-bold tabular-nums md:inline">{{ clock(now) }}</span>
      </div>
      <template v-if="$route.name === 'Home'">
        <ScopeSelector v-model="scope.company" :label="__('Company')" :all-label="__('All Companies')" :options="companyOptions" :disabled="scope.loading" />
        <ScopeSelector v-model="scope.branch" :label="__('Branch')" :all-label="__('All Branches')" :options="branchOptions" :disabled="scope.loading" />
      </template>
      <button
        type="button"
        data-testid="refresh"
        :aria-label="__('Refresh')"
        class="flex justify-center items-center min-h-touch min-w-touch rounded-lg border border-[var(--hair2)] hover:bg-[var(--hover)] transition-colors text-[var(--ac)]"
        @click="reloadKOT"
      >
        <svg class="w-8 h-8" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 18 20">
          <path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 1v5h-5M2 19v-5h5m10-4a8 8 0 0 1-14.947 3.97M1 10a8 8 0 0 1 14.947-3.97"/>
        </svg>
      </button>

      <!-- Reused POS User Dropdown -->
      <div class="relative" ref="userMenuRef">
        <button
          @click="toggleUserMenu"
          :aria-label="userName"
          class="flex items-center justify-center gap-2 px-2.5 min-h-touch min-w-touch rounded-lg hover:bg-[var(--hover)] transition-colors text-[var(--t2)] hover:text-[var(--t1)]"
        >
          <div class="w-8 h-8 bg-[var(--ac)] rounded-full flex items-center justify-center">
            <svg class="w-5 h-5 text-[var(--panel)]" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>
              <circle cx="12" cy="7" r="4"/>
            </svg>
          </div>
          <span v-if="$route.name !== 'KOT'" class="hidden text-base font-medium sm:inline">{{ userName }}</span>
          <svg v-if="$route.name !== 'KOT'" class="w-5 h-5 text-[var(--t3)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        <div v-if="showUserMenu" class="absolute end-0 mt-2 w-72 bg-[var(--panel)] rounded-lg shadow-lg border border-[var(--hair)] z-50">
          <div class="p-4 border-b border-[var(--hair)]">
            <p class="text-lg font-semibold text-[var(--t1)]">{{ userName }}</p>
            <p class="text-sm font-semibold text-[var(--t3)]">{{ userId }}</p>
          </div>
          <div class="py-2">
            <button
              @click="switchToDashboard"
              class="flex justify-start items-center w-full min-h-touch px-4 text-lg font-semibold text-[var(--t2)] hover:bg-[var(--hover)] transition-colors"
            >
              <svg class="w-4 h-4 me-3 text-[var(--t3)]" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect width="20" height="14" x="2" y="3" rx="2"/>
                <line x1="8" x2="16" y1="21" y2="21"/>
                <line x1="12" x2="12" y1="17" y2="21"/>
              </svg>
              {{ __("Switch to dashboard") }}
            </button>
            
            <button
              @click="logout"
              class="flex justify-start items-center w-full min-h-touch px-4 text-lg font-semibold text-[var(--rd)] hover:bg-[var(--rd-t)] hover:text-[var(--rd)] transition-colors"
            >
              <svg class="w-4 h-4 me-3 text-[var(--rd)]" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
                <polyline points="16 17 21 12 16 7"/>
                <line x1="21" x2="9" y1="12" y2="12"/>
              </svg>
              {{ __("Logout") }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </header>
</template>

<script>
import urimosaicImage from "@/assets/logos/mosaic.jpg";
import { t } from "../i18n";
import { clock, kitchenStatus } from "../composables/kitchenStatus";
import ScopeSelector from "./ScopeSelector.vue";
import { productionScopeKey } from "../composables/productionScope";

export default {
  name: "Header",
  components: { ScopeSelector },
  inject: { scope: { from: productionScopeKey } },
  computed: {
    companyOptions() {
      return this.scope.companies.map((company) => ({ value: company.name, label: company.company_name || company.name }));
    },
    branchOptions() {
      return this.scope.branches.map((branch) => ({ value: branch.name, label: branch.branch || branch.name }));
    },
  },
  data() {
    return {
      imagePath: urimosaicImage,
      status: kitchenStatus,
      now: new Date(),
      showUserMenu: false,
      userName: t("User"),
      userId: ""
    };
  },
  methods: {
    clock,
    showMore() {
      window.dispatchEvent(new CustomEvent("mosaic:more"));
    },
    // A page reload while offline would lose the tickets on screen, so the
    // kitchen screen only asks for them again.
    reloadKOT() {
      if (this.$route.name === "KOT") window.dispatchEvent(new CustomEvent("mosaic:refresh"));
      else window.location.reload();
    },
    toggleUserMenu() {
      this.showUserMenu = !this.showUserMenu;
    },
    switchToDashboard() {
      this.showUserMenu = false;
      window.location.href = '/ury/dashboard';
    },
    async logout() {
      this.showUserMenu = false;
      try {
        await fetch('/api/method/logout', { method: 'POST' });
      } catch (e) {
        console.error(e);
      }
      window.location.href = '/login?redirect-to=%2Fmosaic';
    },
    handleClickOutside(event) {
      if (this.$refs.userMenuRef && !this.$refs.userMenuRef.contains(event.target)) {
        this.showUserMenu = false;
      }
    },
    async fetchUser() {
      try {
        const res = await fetch('/api/method/frappe.auth.get_logged_user');
        const data = await res.json();
        if (data.message) {
          this.userId = data.message;
          const userRes = await fetch(`/api/method/frappe.client.get_value?doctype=User&filters={"name":"${data.message}"}&fieldname=full_name`);
          const userData = await userRes.json();
          if (userData.message && userData.message.full_name) {
            this.userName = userData.message.full_name;
          } else {
            this.userName = data.message;
          }
        }
      } catch (err) {
        console.error("Failed to fetch user", err);
      }
    }
  },
  mounted() {
    document.addEventListener('mousedown', this.handleClickOutside);
    this.fetchUser();
    this.clockTimer = setInterval(() => (this.now = new Date()), 10000);
  },
  unmounted() {
    clearInterval(this.clockTimer);
    document.removeEventListener('mousedown', this.handleClickOutside);
  }
};
</script>
