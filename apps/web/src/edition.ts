// Web extension points (MNX-083). The hosted cloud adds its marketing site, billing UI and
// founder console from src/cloud/index.tsx, which the open-source tree does not have. Vite's
// glob import returns nothing when that file is absent, so the community build simply runs
// without these pieces.
/// <reference types="vite/client" />
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ComponentType } from "react";

export interface WebEdition {
  LandingPage?: ComponentType<any>;
  PricingPage?: ComponentType<any>;
  LegalPage?: ComponentType<any>;
  /** Paths served by LegalPage, mapped to its `kind` prop. */
  legalRoutes?: Record<string, string>;
  RedeemPage?: ComponentType<any>;
  AdminDashboardSection?: ComponentType<any>;
  CheckoutDialog?: ComponentType<any>;
  BillingCard?: ComponentType<any>;
  UsageMetersCard?: ComponentType<any>;
  SiteFooter?: ComponentType<any>;
  /** Opens a Paddle transaction from a payment link (/app?_ptxn=…). */
  openTransactionCheckout?: (config: any, txn: string, onDone: () => void) => unknown;
}

const modules = import.meta.glob<{ default: WebEdition }>("./cloud/index.tsx", { eager: true });

export const cloud: WebEdition = Object.values(modules)[0]?.default ?? {};
export const isCommunityEdition = Object.keys(modules).length === 0;
