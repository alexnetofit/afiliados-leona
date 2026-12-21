"use client";

import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { panelCashCents } from "@/lib/withdraw-balance";
import type { User } from "@supabase/supabase-js";
import type {
  Profile,
  Affiliate,
  AffiliateLink,
  Subscription,
  Transaction,
  MonthlyPayout,
  AffiliateSummary,
} from "@/types";

// ============================================
// Helpers
// ============================================

// O Supabase limita cada query a 1000 linhas. Afiliados com mais de 1000
// transações (ex.: top afiliados) tinham o saldo truncado — paginamos pra
// somar TODAS as comissões/estornos e bater com o painel admin.
async function fetchAllPaged<T>(
  makeQuery: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let page = 0; page < 200; page++) {
    const from = page * PAGE;
    const { data, error } = await makeQuery(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

// ============================================
// Types
// ============================================

export interface ManagedSubscription extends Subscription {
  managed_affiliate_name?: string;
}

export interface WithdrawBalanceClient {
  liquidoLiberadoCents: number;
  sacadoCents: number;
  saldoDisponivelCents: number;
  ajustePendenteCents: number;
  compensacaoCents: number;
  recebidoCents: number;
}

interface AppData {
  // User data
  user: User | null;
  profile: Profile | null;
  affiliate: Affiliate | null;
  isAdmin: boolean;
  isManager: boolean;

  // Affiliate data
  links: AffiliateLink[];
  subscriptions: Subscription[];
  managedSubscriptions: ManagedSubscription[];
  transactions: Transaction[];
  payouts: MonthlyPayout[];
  summary: AffiliateSummary | null;
  withdrawnDateLabels: Map<string, { status: string; paid_at: string | null; amount_text: string | null }>;
  withdrawBalance: WithdrawBalanceClient | null;

  // State
  isLoading: boolean;
  isInitialized: boolean;

  // Actions
  refetch: () => Promise<void>;
  refetchLinks: () => Promise<void>;
  logout: () => Promise<void>;
}

const defaultAppData: AppData = {
  user: null,
  profile: null,
  affiliate: null,
  isAdmin: false,
  isManager: false,
  links: [],
  subscriptions: [],
  managedSubscriptions: [],
  transactions: [],
  payouts: [],
  summary: null,
  withdrawnDateLabels: new Map(),
  withdrawBalance: null,
  isLoading: true,
  isInitialized: false,
  refetch: async () => {},
  refetchLinks: async () => {},
  logout: async () => {},
};

const AppDataContext = createContext<AppData>(defaultAppData);

// ============================================
// Provider
// ============================================

export function AppDataProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [affiliate, setAffiliate] = useState<Affiliate | null>(null);
  const [links, setLinks] = useState<AffiliateLink[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [managedSubscriptions, setManagedSubscriptions] = useState<ManagedSubscription[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [payouts, setPayouts] = useState<MonthlyPayout[]>([]);
  const [summary, setSummary] = useState<AffiliateSummary | null>(null);
  const [withdrawnDateLabels, setWithdrawnDateLabels] = useState<Map<string, { status: string; paid_at: string | null; amount_text: string | null }>>(new Map());
  const [withdrawBalance, setWithdrawBalance] = useState<WithdrawBalanceClient | null>(null);
  const [isManager, setIsManager] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isInitialized, setIsInitialized] = useState(false);

  const supabase = createClient();

  // Calculate summary from data
  const calculateSummary = useCallback(
    (
      txs: Transaction[],
      pays: MonthlyPayout[],
      subs: Subscription[],
      wLabels: Map<string, { status: string; paid_at: string | null; amount_text: string | null }>
    ): AffiliateSummary => {
      const now = new Date();

      const pendingCents = txs
        .filter((t) => t.available_at && new Date(t.available_at) > now)
        .reduce((sum, t) => sum + t.commission_amount_cents, 0);

      const releasedCents = txs
        .filter((t) => t.available_at && new Date(t.available_at) <= now)
        .reduce((sum, t) => sum + t.commission_amount_cents, 0);

      // O saque debita o valor que saiu, não o grupo da data do botão.
      // Esse grupo pode ser menor: o PIX também leva períodos anteriores.
      const cash = panelCashCents(
        releasedCents,
        [...wLabels.values()].map((val) => ({
          status: val.status,
          amount_text: val.amount_text,
        }))
      );

      const monthlyPaidCents = pays
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + p.total_payable_cents, 0);

      return {
        pending_cents: pendingCents,
        available_cents: Math.max(cash.availableCents - monthlyPaidCents, 0),
        paid_cents: cash.receivedCents + monthlyPaidCents,
        total_trials: subs.filter((s) => s.is_trial || s.status === "trialing").length,
        total_subscriptions: subs.length,
        active_subscriptions: subs.filter((s) => s.status === "active").length,
      };
    },
    []
  );

  // Fetch all affiliate data
  const fetchAffiliateData = useCallback(
    async (affiliateId: string) => {
      const [linksRes, subsData, txsDataPaged, payoutsRes] = await Promise.all([
        supabase
          .from("affiliate_links")
          .select("*")
          .eq("affiliate_id", affiliateId)
          .order("created_at", { ascending: false }),
        fetchAllPaged<Subscription>((from, to) =>
          supabase
            .from("subscriptions")
            .select("*")
            .eq("affiliate_id", affiliateId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to)
        ),
        fetchAllPaged<Transaction>((from, to) =>
          supabase
            .from("transactions")
            .select("*")
            .eq("affiliate_id", affiliateId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to)
        ),
        supabase
          .from("monthly_payouts")
          .select("*")
          .eq("affiliate_id", affiliateId)
          .order("month", { ascending: false }),
      ]);

      // Fetch withdraw status via API (bypasses RLS)
      let wLabels = new Map<string, { status: string; paid_at: string | null; amount_text: string | null }>();
      let wBalance: WithdrawBalanceClient | null = null;
      try {
        const wRes = await fetch(`/api/withdraw/status?affiliateId=${affiliateId}`);
        if (wRes.ok) {
          const wData = await wRes.json();
          const withdraws = wData.withdraws || {};
          wLabels = new Map(Object.entries(withdraws) as [string, { status: string; paid_at: string | null; amount_text: string | null }][]);
          if (wData.balance) wBalance = wData.balance as WithdrawBalanceClient;
        }
      } catch {
        // silently fail
      }

      const linksData = (linksRes.data || []) as AffiliateLink[];
      const txsData = txsDataPaged;
      const paysData = (payoutsRes.data || []) as MonthlyPayout[];

      setLinks(linksData);
      setSubscriptions(subsData);
      setTransactions(txsData);
      setPayouts(paysData);
      const baseSummary = calculateSummary(txsData, paysData, subsData, wLabels);
      setSummary(
        wBalance
          ? {
              ...baseSummary,
              available_cents: Math.max(wBalance.saldoDisponivelCents, 0),
              paid_cents: Math.max(wBalance.recebidoCents ?? baseSummary.paid_cents, 0),
            }
          : baseSummary
      );
      setWithdrawnDateLabels(wLabels);
      setWithdrawBalance(wBalance);
    },
    [supabase, calculateSummary]
  );

  // Fetch all data
  const fetchAllData = useCallback(async () => {
    try {
      // Get user
      const {
        data: { user: currentUser },
      } = await supabase.auth.getUser();

      if (!currentUser) {
        setUser(null);
        setProfile(null);
        setAffiliate(null);
        setLinks([]);
        setSubscriptions([]);
        setManagedSubscriptions([]);
        setTransactions([]);
        setPayouts([]);
        setSummary(null);
        setWithdrawnDateLabels(new Map());
        setWithdrawBalance(null);
        setIsManager(false);
        return;
      }

      setUser(currentUser);

      // Fetch profile
      const { data: profileData } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", currentUser.id)
        .single();

      const typedProfile = profileData as Profile | null;
      setProfile(typedProfile);

      // If not admin, fetch affiliate data
      if (typedProfile?.role !== "admin") {
        const { data: affiliateData } = await supabase
          .from("affiliates")
          .select("*")
          .eq("user_id", currentUser.id)
          .single();

        const typedAffiliate = affiliateData as Affiliate | null;
        setAffiliate(typedAffiliate);

        if (typedAffiliate?.id) {
          const [, mgrResult, managedSubsResult] = await Promise.all([
            fetchAffiliateData(typedAffiliate.id),
            supabase
              .from("manager_affiliates")
              .select("id")
              .eq("manager_id", typedAffiliate.id)
              .limit(1),
            fetch("/api/manager/subscriptions")
              .then((r) => (r.ok ? r.json() : { subscriptions: [] }))
              .catch(() => ({ subscriptions: [] })),
          ]);

          const hasManagedAffiliates = !!(mgrResult.data && mgrResult.data.length > 0);
          const userIsManager = hasManagedAffiliates || typedAffiliate.is_manager === true;
          setIsManager(userIsManager);
          setManagedSubscriptions(
            userIsManager ? (managedSubsResult.subscriptions || []) : []
          );
        }
      }
    } catch (error) {
      console.error("Error fetching app data:", error);
    } finally {
      setIsLoading(false);
      setIsInitialized(true);
    }
  }, [supabase, fetchAffiliateData]);

  // Refetch links only (for when creating new links)
  const refetchLinks = useCallback(async () => {
    if (!affiliate?.id) return;

    const { data } = await supabase
      .from("affiliate_links")
      .select("*")
      .eq("affiliate_id", affiliate.id)
      .order("created_at", { ascending: false });

    setLinks((data || []) as AffiliateLink[]);
  }, [supabase, affiliate?.id]);

  // Logout
  const logout = useCallback(async () => {
    await supabase.auth.signOut();
    setUser(null);
    setProfile(null);
    setAffiliate(null);
    setLinks([]);
    setSubscriptions([]);
    setTransactions([]);
    setPayouts([]);
    setSummary(null);
    setWithdrawnDateLabels(new Map());
    setWithdrawBalance(null);
    setIsManager(false);
    setManagedSubscriptions([]);
  }, [supabase]);

  // Initial fetch
  useEffect(() => {
    fetchAllData();

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        // Only refetch if user changed
        if (session.user.id !== user?.id) {
          fetchAllData();
        }
      } else {
        setUser(null);
        setProfile(null);
        setAffiliate(null);
        setLinks([]);
        setSubscriptions([]);
        setTransactions([]);
        setPayouts([]);
        setSummary(null);
        setWithdrawnDateLabels(new Map());
        setWithdrawBalance(null);
        setIsManager(false);
        setManagedSubscriptions([]);
        setIsLoading(false);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const value: AppData = {
    user,
    profile,
    affiliate,
    isAdmin: profile?.role === "admin",
    isManager,
    links,
    subscriptions,
    managedSubscriptions,
    transactions,
    payouts,
    summary,
    withdrawnDateLabels,
    withdrawBalance,
    isLoading,
    isInitialized,
    refetch: fetchAllData,
    refetchLinks,
    logout,
  };

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

// ============================================
// Hook
// ============================================

export function useAppData() {
  const context = useContext(AppDataContext);
  if (!context) {
    throw new Error("useAppData must be used within an AppDataProvider");
  }
  return context;
}
