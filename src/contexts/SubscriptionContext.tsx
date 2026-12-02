import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./AuthContext";
import { TIER_LIMITS, type TierLimit } from "@/lib/limits";
import { canSendOn as orgCanSendOn, canSendSms as orgCanSendSms, hasPaidAccess, type MessageChannel } from "@/lib/access";

type Tier = "starter" | "growth" | "pro";

export interface Organisation {
  id: string;
  name: string;
  email: string | null;
  logo_url: string | null;
  phone: string | null;
  website: string | null;
  recall_interval_months?: number;
  subscription_tier: Tier;
  trial_ends_at: string;
  subscription_active: boolean;
  subscription_period_end: string | null;
  pending_tier?: Tier | null;
  payfast_token?: string | null;
  status: string;
}

export interface OrganisationRole {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  is_builtin?: boolean;
}

export interface OrganisationMembership {
  id: string;
  organisation_id: string;
  user_id: string;
  role_id: string | null;
  status: string;
  role?: OrganisationRole | null;
}

interface SubscriptionContextType {
  tier: Tier;
  trialEndsAt: Date | null;
  isTrialActive: boolean;
  isSubscriptionActive: boolean;
  isAdmin: boolean;
  isOrgAdmin: boolean;
  isPlatformAdmin: boolean;
  organisation: Organisation | null;
  membership: OrganisationMembership | null;
  permissions: string[];
  loading: boolean;
  canAccess: (feature: Feature) => boolean;
  hasPermission: (permission: string) => boolean;
  patientLimit: number;
  /** Full tier limits (patients/automations/seats/channels) for the current tier. */
  limits: TierLimit;
  /** Downgrade scheduled to take effect at the next billing date, if any. */
  pendingTier: Tier | null;
  /** Whether the org may send SMS (paid Growth/Pro; never Starter or the trial). */
  canSendSms: boolean;
  /** Whether the org may send on a channel (tier includes it; SMS/WhatsApp need paid access). Mirrors /api/messages/send. */
  canSendOn: (channel: MessageChannel) => boolean;
  refreshSubscription: () => Promise<void>;
  refreshOrganisationAuth: () => Promise<void>;
}

export type Feature =
  | "automation"
  | "segmentation"
  | "messaging"
  | "campaigns"
  | "advanced_automation"
  | "priority_support"
  | "bulk_messaging";

const TIER_FEATURES: Record<Tier, Feature[]> = {
  starter: ["automation"],
  growth: ["automation", "segmentation", "messaging", "campaigns"],
  pro: ["automation", "segmentation", "messaging", "campaigns", "advanced_automation", "priority_support", "bulk_messaging"],
};

const SubscriptionContext = createContext<SubscriptionContextType>({
  tier: "starter",
  trialEndsAt: null,
  isTrialActive: false,
  isSubscriptionActive: false,
  isAdmin: false,
  isOrgAdmin: false,
  isPlatformAdmin: false,
  organisation: null,
  membership: null,
  permissions: [],
  loading: true,
  canAccess: () => false,
  hasPermission: () => false,
  patientLimit: TIER_LIMITS.starter.patients,
  limits: TIER_LIMITS.starter,
  pendingTier: null,
  canSendSms: false,
  canSendOn: () => false,
  refreshSubscription: async () => {},
  refreshOrganisationAuth: async () => {},
});

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [tier, setTier] = useState<Tier>("starter");
  const [trialEndsAt, setTrialEndsAt] = useState<Date | null>(null);
  const [subscriptionActive, setSubscriptionActive] = useState(false);
  const [periodEnd, setPeriodEnd] = useState<Date | null>(null);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [organisation, setOrganisation] = useState<Organisation | null>(null);
  const [membership, setMembership] = useState<OrganisationMembership | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchSubscription = useCallback(async () => {
    if (!user) {
      setTier("starter");
      setTrialEndsAt(null);
      setSubscriptionActive(false);
      setIsPlatformAdmin(false);
      setOrganisation(null);
      setMembership(null);
      setPermissions([]);
      setLoading(false);
      return;
    }

    setLoading(true);

    const { data, error } = await (supabase as any).rpc("get_current_auth_context");
    if (error) {
      console.error("Failed to load organisation auth context", error);
      setIsPlatformAdmin(false);
      setOrganisation(null);
      setMembership(null);
      setPermissions([]);
      setLoading(false);
      return;
    }

    const nextOrganisation = data?.organisation as Organisation | null;
    const nextMembership = data?.membership as OrganisationMembership | null;
    const nextPermissions = Array.isArray(data?.permissions) ? data.permissions : [];

    setOrganisation(nextOrganisation);
    setMembership(nextMembership);
    setPermissions(nextPermissions);
    setIsPlatformAdmin(Boolean(data?.is_platform_admin));

    if (nextOrganisation) {
      setTier(nextOrganisation.subscription_tier);
      setTrialEndsAt(nextOrganisation.trial_ends_at ? new Date(nextOrganisation.trial_ends_at) : null);
      setSubscriptionActive(nextOrganisation.subscription_active);
      setPeriodEnd(
        nextOrganisation.subscription_period_end ? new Date(nextOrganisation.subscription_period_end) : null,
      );
    } else {
      setTier("starter");
      setTrialEndsAt(null);
      setSubscriptionActive(false);
      setPeriodEnd(null);
    }

    setLoading(false);
    // Keyed on the user id: the user object is replaced on every hourly token
    // refresh, which used to refetch and flash ProtectedRoute's loading screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    fetchSubscription();
  }, [fetchSubscription]);

  const isTrialActive = trialEndsAt ? new Date() < trialEndsAt : false;
  // Paid access lapses at subscription_period_end (+3-day grace), set by the
  // PayFast ITN on each successful charge. A NULL period end means the org has
  // never successfully paid; the trial is what carries new orgs. Rules live in
  // src/lib/access.ts, shared with the server.
  const isPaidActive = hasPaidAccess({
    subscription_tier: tier,
    subscription_active: subscriptionActive,
    subscription_period_end: periodEnd?.toISOString() ?? null,
    trial_ends_at: trialEndsAt?.toISOString() ?? null,
  });
  const isSubscriptionActive = isPaidActive || isTrialActive;
  // Mirrors the /api/messages/send gate (src/lib/access.ts).
  const canSendSms = !!organisation && orgCanSendSms(organisation);
  const canSendOn = (channel: MessageChannel) => !!organisation && orgCanSendOn(organisation, channel);
  const isOrgAdmin = membership?.role?.key === "org_admin";
  const isAdmin = isPlatformAdmin;

  const hasPermission = (permission: string): boolean => {
    if (isPlatformAdmin) return true;
    return permissions.includes(permission);
  };

  const canAccess = (feature: Feature): boolean => {
    if (isPlatformAdmin) return true;
    if (!isSubscriptionActive) return false;
    return TIER_FEATURES[tier].includes(feature);
  };

  return (
    <SubscriptionContext.Provider
      value={{
        tier,
        trialEndsAt,
        isTrialActive,
        isSubscriptionActive,
        isAdmin,
        isOrgAdmin,
        isPlatformAdmin,
        organisation,
        membership,
        permissions,
        loading,
        canAccess,
        hasPermission,
        patientLimit: TIER_LIMITS[tier].patients,
        limits: TIER_LIMITS[tier],
        pendingTier: (organisation?.pending_tier as Tier | null) ?? null,
        canSendSms,
        canSendOn,
        refreshSubscription: fetchSubscription,
        refreshOrganisationAuth: fetchSubscription,
      }}
    >
      {children}
    </SubscriptionContext.Provider>
  );
}

export const useSubscription = () => useContext(SubscriptionContext);
