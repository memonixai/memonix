import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyPlanOverrides, PlanIdValues, type PlanOverride, type PlanOverrides } from "@memonix/shared";
import { App } from "./App";
import { initBrowserMonitoring } from "./lib/monitoring";
import "./index.css";

/**
 * Plans (names, prices, limits, which are sold) are edited in the founder CRM. Fetch the
 * effective plans before the first render so every `PLANS.x` reader shows CRM values; fall
 * back to the code defaults if the API is slow or down.
 */
async function loadPlans(): Promise<void> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch("/api/plans", { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const body = (await res.json()) as { plans?: Array<Record<string, unknown> & { id: string }> };
    const overrides: PlanOverrides = {};
    for (const p of body.plans ?? []) {
      if (!(PlanIdValues as readonly string[]).includes(p.id)) continue;
      overrides[p.id as keyof PlanOverrides] = {
        name: p.name as string,
        audience: p.audience as string,
        support: p.support as string,
        listed: p.listed as boolean,
        paddlePriceIds: p.paddlePriceIds as PlanOverride["paddlePriceIds"],
        pricing: p.pricing as never,
        limits: p.limits as never,
        features: p.features as never,
      };
    }
    applyPlanOverrides(overrides);
  } catch {
    // Keep code defaults.
  }
}

// MNX-037: Sentry loads in the background and only when the server has a DSN configured.
void initBrowserMonitoring();

void loadPlans().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
