"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import {
  Card, MetricCard, LoadingScreen, Button, Input, Select, Badge,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from "@/components/ui/index";
import {
  DollarSign, TrendingUp, TrendingDown, Wallet, Plus, Trash2,
  ChevronDown, ChevronRight, BarChart3, X, RefreshCw, Pencil, Check,
  ArrowDownToLine, Loader2,
} from "lucide-react";
import { formatCurrency, cn } from "@/lib/utils";
import { financeUsesPagarmeOnly, pagarmeUsesUniversalD8 } from "@/lib/pagarme";

interface AbacateBalance {
  available: number;
  pending: number;
  blocked: number;
}

interface ManualCost {
  id: string;
  category: string;
  description: string | null;
  amount_cents: number;
}

interface Period {
  label: string;
  startDate: string;
  endDate: string;
  stripeRevenueBrlCents: number;
  stripeRevenueUsdCents: number;
  abacateRevenueCents: number;
  pagarmeRevenueCents: number;
  paddleRevenueCents: number;
  usdBrlRate: number;
  affiliateCostCents: number;
  manualCosts: ManualCost[];
  manualCostsTotalCents: number;
  revenueCached: boolean;
}

interface RevenueCache {
  stripeRevenueBrlCents: number;
  stripeRevenueUsdCents: number;
  abacateRevenueCents: number;
  pagarmeRevenueCents: number;
  paddleRevenueCents: number;
  usdBrlRate: number;
}

const LS_KEY = "fin_revenue_cache";

function readRevenueCache(): Record<string, RevenueCache> {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeRevenueCache(label: string, data: RevenueCache) {
  try {
    const cache = readRevenueCache();
    cache[label] = data;
    localStorage.setItem(LS_KEY, JSON.stringify(cache));
  } catch { /* */ }
}

/** A partir de Jul/2026: card Paddle manual (Payoneer). */
function financeShowsPaddleManual(periodLabel: string): boolean {
  const [y, m] = periodLabel.split("-").map(Number);
  return y > 2026 || (y === 2026 && m >= 7);
}

const COST_CATEGORIES = [
  "Infraestrutura", "Marketing", "Pessoal", "Ferramentas", "Impostos", "Outro",
];

/** Maio/2026+: imposto automático sobre faturamento PagarMe. */
const AUTO_TAX_PAGARME_PERCENT = 2.8;

function getAutoPagarmeTaxCents(periodLabel: string, pagarmeCents: number): number {
  if (!financeUsesPagarmeOnly(periodLabel) || pagarmeCents <= 0) return 0;
  return Math.round(pagarmeCents * AUTO_TAX_PAGARME_PERCENT / 100);
}

function getManualCostsExcludingAutoTax(period: Period): number {
  if (!financeUsesPagarmeOnly(period.label)) return period.manualCostsTotalCents;
  return period.manualCosts
    .filter((c) => c.category !== "Impostos")
    .reduce((sum, c) => sum + c.amount_cents, 0);
}

interface ProfitShare { name: string; percent: number; isCost?: boolean }

function getProfitShares(periodLabel: string): ProfitShare[] {
  const [y, m] = periodLabel.split("-").map(Number);
  const partnersAprilPlus: ProfitShare[] = [
    { name: "Alex", percent: 40 },
    { name: "Dai", percent: 20 },
    { name: "Fabiano", percent: 20 },
    { name: "Ericson", percent: 20 },
  ];
  // Nov/2026+: Adailton cai para 2,3% e Suporte Nível 2 sai do rateio.
  if (y > 2026 || (y === 2026 && m >= 11)) {
    return [
      { name: "Parceiro Adailton", percent: 2.3, isCost: true },
      ...partnersAprilPlus,
    ];
  }
  // Jun–Out/2026
  if (y === 2026 && m >= 6) {
    return [
      { name: "Parceiro Adailton", percent: 2.5, isCost: true },
      { name: "Suporte Nível 2", percent: 2.5, isCost: true },
      ...partnersAprilPlus,
    ];
  }
  if (y === 2026 && m === 5) {
    return [
      { name: "Caíque", percent: 3, isCost: true },
      { name: "Suporte Nível 2", percent: 2.5, isCost: true },
      ...partnersAprilPlus,
    ];
  }
  if (y > 2026 || (y === 2026 && m >= 4)) {
    return partnersAprilPlus;
  }
  if (y === 2026 && m === 3) {
    return [
      { name: "Alex", percent: 40 },
      { name: "Dai", percent: 20 },
      { name: "Fabiano", percent: 20 },
      { name: "Ericson", percent: 20 },
      { name: "Caique", percent: 5, isCost: true },
    ];
  }
  // Jan, Fev 2026
  return [
    { name: "Alex", percent: 38 },
    { name: "Dai", percent: 7.5 },
    { name: "Fabiano", percent: 7.5 },
    { name: "Ericson", percent: 22 },
    { name: "Caique", percent: 10 },
  ];
}

export default function FinanceiroPage() {
  const [periods, setPeriods] = useState<Period[]>([]);
  const [formatLabels, setFormatLabels] = useState<Record<string, string>>({});
  const [currentPeriod, setCurrentPeriod] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [loadingRevenue, setLoadingRevenue] = useState<Record<string, boolean>>({});
  const [expandedPeriod, setExpandedPeriod] = useState<string | null>(null);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState("Infraestrutura");
  const [newDescription, setNewDescription] = useState("");
  const [newAmount, setNewAmount] = useState("");
  const [taxAbacatePct, setTaxAbacatePct] = useState("7");
  const [taxPagarmePct, setTaxPagarmePct] = useState("3");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [editingAbacate, setEditingAbacate] = useState<string | null>(null);
  const [abacateInput, setAbacateInput] = useState("");
  const [editingPaddle, setEditingPaddle] = useState<string | null>(null);
  const [paddleInput, setPaddleInput] = useState("");
  const [dolarHoje, setDolarHoje] = useState<number | null>(null);
  const didInit = useRef(false);

  const [abacateBalance, setAbacateBalance] = useState<AbacateBalance | null>(null);
  const [abacateLoading, setAbacateLoading] = useState(false);
  const [withdrawPixKey, setWithdrawPixKey] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawResult, setWithdrawResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showWithdrawForm, setShowWithdrawForm] = useState(false);

  const applyLocalFallback = useCallback((periodsData: Period[], cp: string) => {
    const cache = readRevenueCache();
    return periodsData.map((p) => {
      if (p.label === cp || p.revenueCached) return p;
      const local = cache[p.label];
      if (local) return { ...p, ...local, revenueCached: true };
      return p;
    });
  }, []);

  const fetchPeriods = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/financeiro");
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      const merged = applyLocalFallback(data.periods, data.currentPeriod);
      setPeriods(merged);
      setFormatLabels(data.formatLabel);
      setCurrentPeriod(data.currentPeriod);
      return { currentPeriod: data.currentPeriod as string, periods: merged as Period[] };
    } catch (e) {
      console.error("fetchPeriods error:", e);
      return null;
    } finally {
      setIsLoading(false);
    }
  }, [applyLocalFallback]);

  const fetchRevenue = useCallback(async (label: string) => {
    setLoadingRevenue((prev) => ({ ...prev, [label]: true }));
    try {
      const res = await fetch(`/api/admin/financeiro?revenue=${label}`);
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      setPeriods((prev) =>
        prev.map((p) => {
          if (p.label !== label) return p;
          const pagarmeOnly = financeUsesPagarmeOnly(label);
          const keepAbacate = !pagarmeOnly && p.abacateRevenueCents > 0;
          const rev: RevenueCache = {
            stripeRevenueBrlCents: pagarmeOnly ? 0 : data.stripeRevenueBrlCents,
            stripeRevenueUsdCents: pagarmeOnly ? 0 : data.stripeRevenueUsdCents,
            abacateRevenueCents: keepAbacate ? p.abacateRevenueCents : (pagarmeOnly ? 0 : data.abacateRevenueCents),
            pagarmeRevenueCents: data.pagarmeRevenueCents ?? 0,
            paddleRevenueCents: p.paddleRevenueCents ?? 0,
            usdBrlRate: pagarmeOnly ? 0 : data.usdBrlRate,
          };
          writeRevenueCache(label, rev);
          return { ...p, ...rev, revenueCached: true };
        })
      );
    } catch (e) {
      console.error(`fetchRevenue(${label}) error:`, e);
    } finally {
      setLoadingRevenue((prev) => ({ ...prev, [label]: false }));
    }
  }, []);

  const fetchAbacateBalance = useCallback(async () => {
    setAbacateLoading(true);
    try {
      const res = await fetch("/api/admin/abacatepay");
      if (res.ok) {
        const data = await res.json();
        setAbacateBalance(data.balance);
      }
    } catch { /* */ } finally {
      setAbacateLoading(false);
    }
  }, []);

  const handleWithdraw = async () => {
    const amountCents = Math.round(parseFloat(withdrawAmount || "0") * 100);
    if (amountCents < 350 || !withdrawPixKey.trim()) return;
    setWithdrawing(true);
    setWithdrawResult(null);
    try {
      const res = await fetch("/api/admin/abacatepay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: amountCents, pixKey: withdrawPixKey.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        setWithdrawResult({ ok: true, msg: `Saque criado: ${data.withdraw?.id || "OK"} — ${data.withdraw?.status || "PENDING"}` });
        setWithdrawAmount("");
        setWithdrawPixKey("");
        setShowWithdrawForm(false);
        fetchAbacateBalance();
      } else {
        setWithdrawResult({ ok: false, msg: data.error || "Erro ao criar saque" });
      }
    } catch {
      setWithdrawResult({ ok: false, msg: "Erro de conexão" });
    } finally {
      setWithdrawing(false);
    }
  };

  const fetchDolar = useCallback(() => {
    fetch("https://economia.awesomeapi.com.br/json/last/USD-BRL")
      .then((r) => r.json())
      .then((j) => {
        const rate = parseFloat(j.USDBRL?.bid || "0");
        if (rate > 0) setDolarHoje(rate);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    fetchPeriods().then((res) => {
      if (!res) return;
      const cur = res.periods.find((p) => p.label === res.currentPeriod);
      if (cur && !cur.revenueCached) fetchRevenue(res.currentPeriod);
    });
    fetchDolar();
    fetchAbacateBalance();
  }, [fetchPeriods, fetchRevenue, fetchDolar, fetchAbacateBalance]);

  useEffect(() => {
    const onFocus = () => fetchDolar();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") fetchDolar();
    });
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [fetchDolar]);

  const handleAddCost = async (periodLabel: string) => {
    const isTax = newCategory === "Impostos";
    if (!isTax && (!newAmount || parseFloat(newAmount) <= 0)) return;

    let amountCents: number;
    let description: string | null;

    if (isTax) {
      const period = periods.find((p) => p.label === periodLabel);
      const pagarmeOnly = period ? financeUsesPagarmeOnly(period.label) : false;
      const abacate = pagarmeOnly ? 0 : (period?.abacateRevenueCents || 0);
      const pagarme = period?.pagarmeRevenueCents || 0;
      const aPct = parseFloat(taxAbacatePct || "0");
      const pPct = parseFloat(taxPagarmePct || "0");
      const abacateTax = Math.round(abacate * aPct / 100);
      const pagarmeTax = Math.round(pagarme * pPct / 100);
      amountCents = abacateTax + pagarmeTax;
      if (amountCents <= 0) return;

      description = "Imposto";
    } else {
      amountCents = Math.round(parseFloat(newAmount) * 100);
      description = newDescription || null;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/admin/costs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period_label: periodLabel,
          category: newCategory,
          description,
          amount_cents: amountCents,
        }),
      });
      if (res.ok) {
        setAddingTo(null);
        setNewDescription("");
        setNewAmount("");
        setNewCategory("Infraestrutura");
        setTaxAbacatePct("7");
        setTaxPagarmePct("3");
        await fetchPeriods();
      }
    } catch { /* */ } finally {
      setSaving(false);
    }
  };

  const handleSaveAbacate = async (label: string) => {
    const cents = Math.round(parseFloat(abacateInput || "0") * 100);
    setPeriods((prev) =>
      prev.map((p) => {
        if (p.label !== label) return p;
        const updated = { ...p, abacateRevenueCents: cents, revenueCached: true };
        writeRevenueCache(label, {
          stripeRevenueBrlCents: p.stripeRevenueBrlCents,
          stripeRevenueUsdCents: p.stripeRevenueUsdCents,
          abacateRevenueCents: cents,
          pagarmeRevenueCents: p.pagarmeRevenueCents,
          paddleRevenueCents: p.paddleRevenueCents ?? 0,
          usdBrlRate: p.usdBrlRate,
        });
        return updated;
      })
    );
    setEditingAbacate(null);
    setAbacateInput("");
    try {
      await fetch("/api/admin/financeiro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period_label: label, abacate_revenue_cents: cents }),
      });
    } catch (e) {
      console.error("Erro ao persistir AbacatePay:", e);
    }
  };

  const handleSavePaddle = async (label: string) => {
    const cents = Math.round(parseFloat(paddleInput || "0") * 100);
    setPeriods((prev) =>
      prev.map((p) => {
        if (p.label !== label) return p;
        const updated = { ...p, paddleRevenueCents: cents, revenueCached: true };
        writeRevenueCache(label, {
          stripeRevenueBrlCents: p.stripeRevenueBrlCents,
          stripeRevenueUsdCents: p.stripeRevenueUsdCents,
          abacateRevenueCents: p.abacateRevenueCents,
          pagarmeRevenueCents: p.pagarmeRevenueCents,
          paddleRevenueCents: cents,
          usdBrlRate: p.usdBrlRate,
        });
        return updated;
      })
    );
    setEditingPaddle(null);
    setPaddleInput("");
    try {
      await fetch("/api/admin/financeiro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period_label: label, paddle_revenue_cents: cents }),
      });
    } catch (e) {
      console.error("Erro ao persistir Paddle:", e);
    }
  };

  const handleDeleteCost = async (id: string) => {
    setDeleting(id);
    try {
      const res = await fetch(`/api/admin/costs?id=${id}`, { method: "DELETE" });
      if (res.ok) await fetchPeriods();
    } catch { /* */ } finally {
      setDeleting(null);
    }
  };

  if (isLoading) return <LoadingScreen message="Carregando financeiro..." />;

  const getStripeBrl = (p: Period) => {
    if (financeUsesPagarmeOnly(p.label)) return 0;
    if (dolarHoje && p.stripeRevenueUsdCents > 0) {
      return Math.round(p.stripeRevenueUsdCents * dolarHoje);
    }
    return p.stripeRevenueBrlCents;
  };

  const getPeriodRevenue = (p: Period, stripeBrl: number) => {
    const paddle = p.paddleRevenueCents || 0;
    if (financeUsesPagarmeOnly(p.label)) return (p.pagarmeRevenueCents || 0) + paddle;
    return stripeBrl + p.abacateRevenueCents + (p.pagarmeRevenueCents || 0) + paddle;
  };

  const getRate = (p: Period) => {
    if (dolarHoje) return dolarHoje;
    return p.usdBrlRate;
  };

  const totals = periods.reduce(
    (acc, p) => {
      const totalRevenue = getPeriodRevenue(p, getStripeBrl(p));
      const manualCosts = getManualCostsExcludingAutoTax(p);
      const autoTax = getAutoPagarmeTaxCents(p.label, p.pagarmeRevenueCents || 0);
      const otherCosts = manualCosts + autoTax;
      acc.revenue += totalRevenue;
      acc.affiliateCosts += p.affiliateCostCents;
      acc.manualCosts += otherCosts;
      acc.profit += totalRevenue - p.affiliateCostCents - otherCosts;
      return acc;
    },
    { revenue: 0, affiliateCosts: 0, manualCosts: 0, profit: 0 }
  );

  return (
    <div className="flex-1 p-6 lg:p-8">
      <div className="max-w-[1400px] mx-auto space-y-6 animate-fade-in-up">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 tracking-tight">Financeiro</h1>
          <p className="text-sm text-zinc-500 mt-1">
            Fechamento mensal (dia 06 a dia 05 do mês seguinte)
            {dolarHoje && (
              <span className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium">
                Dólar comercial: R$ {dolarHoje.toFixed(2)}
              </span>
            )}
          </p>
        </div>

        {/* AbacatePay Balance */}
        <Card noPadding>
          <div className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="h-10 w-10 rounded-lg bg-emerald-100 flex items-center justify-center shrink-0">
                <span className="text-lg">🥑</span>
              </div>
              <div>
                <p className="text-xs text-zinc-500 font-medium">Saldo AbacatePay</p>
                {abacateLoading ? (
                  <div className="flex items-center gap-2 mt-0.5">
                    <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />
                    <span className="text-sm text-zinc-400">Carregando...</span>
                  </div>
                ) : abacateBalance ? (
                  <div className="flex items-center gap-4 mt-0.5">
                    <div>
                      <span className="text-xl font-bold text-emerald-600">
                        {formatCurrency(abacateBalance.available / 100)}
                      </span>
                      <span className="text-xs text-zinc-400 ml-1">disponível</span>
                    </div>
                    {abacateBalance.pending > 0 && (
                      <div className="text-sm text-zinc-500">
                        <span className="font-medium text-amber-600">{formatCurrency(abacateBalance.pending / 100)}</span>
                        <span className="text-xs text-zinc-400 ml-1">pendente</span>
                      </div>
                    )}
                    {abacateBalance.blocked > 0 && (
                      <div className="text-sm text-zinc-500">
                        <span className="font-medium text-error-600">{formatCurrency(abacateBalance.blocked / 100)}</span>
                        <span className="text-xs text-zinc-400 ml-1">bloqueado</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-zinc-400 mt-0.5">Não disponível</p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" icon={RefreshCw} onClick={fetchAbacateBalance} disabled={abacateLoading}>
                Atualizar
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={ArrowDownToLine}
                onClick={() => {
                  setShowWithdrawForm(!showWithdrawForm);
                  setWithdrawResult(null);
                  if (!showWithdrawForm && abacateBalance) {
                    setWithdrawAmount((abacateBalance.available / 100).toFixed(2));
                    if (!withdrawPixKey) setWithdrawPixKey("50523175000151");
                  }
                }}
                disabled={!abacateBalance || abacateBalance.available < 350}
              >
                Sacar
              </Button>
            </div>
          </div>

          {showWithdrawForm && (
            <div className="border-t border-zinc-100 p-4 bg-zinc-50">
              <div className="flex flex-col sm:flex-row gap-3 items-end">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-zinc-600 mb-1">Chave PIX</label>
                  <Input
                    placeholder="CPF, e-mail, telefone ou chave aleatória"
                    value={withdrawPixKey}
                    onChange={(e) => setWithdrawPixKey(e.target.value)}
                  />
                </div>
                <div className="w-full sm:w-40">
                  <label className="block text-xs font-medium text-zinc-600 mb-1">Valor (R$)</label>
                  <Input
                    type="number"
                    step="0.01"
                    placeholder="0,00"
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  loading={withdrawing}
                  onClick={handleWithdraw}
                  disabled={!withdrawPixKey.trim() || parseFloat(withdrawAmount || "0") < 3.5}
                >
                  Confirmar saque
                </Button>
              </div>
              {parseFloat(withdrawAmount || "0") > 0 && (
                <p className="text-[11px] text-zinc-400 mt-2">
                  Taxa: R$ 0,80 · Valor recebido: {formatCurrency(Math.max(parseFloat(withdrawAmount || "0") - 0.80, 0))}
                </p>
              )}
            </div>
          )}

          {withdrawResult && (
            <div className={cn(
              "px-4 py-2 text-sm border-t",
              withdrawResult.ok ? "bg-emerald-50 text-emerald-700 border-emerald-100" : "bg-red-50 text-red-700 border-red-100"
            )}>
              {withdrawResult.msg}
            </div>
          )}
        </Card>

        {/* Totals */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard icon={TrendingUp} label="Faturamento total" value={formatCurrency(totals.revenue / 100)} color="success" />
          <MetricCard icon={DollarSign} label="Custo com afiliados" value={formatCurrency(totals.affiliateCosts / 100)} color="warning" />
          <MetricCard icon={TrendingDown} label="Outros custos" value={formatCurrency(totals.manualCosts / 100)} color="error" />
          <MetricCard icon={Wallet} label="Lucro líquido" value={formatCurrency(totals.profit / 100)} color={totals.profit >= 0 ? "primary" : "error"} />
        </div>

        {/* Periods */}
        <div className="space-y-3">
          {periods.map((period) => {
            const stripeBrl = getStripeBrl(period);
            const rate = getRate(period);
            const pagarmeCents = period.pagarmeRevenueCents || 0;
            const paddleCents = period.paddleRevenueCents || 0;
            const pagarmeOnly = financeUsesPagarmeOnly(period.label);
            const showPaddle = financeShowsPaddleManual(period.label);
            const totalRevenue = getPeriodRevenue(period, stripeBrl);
            const manualCostsCents = getManualCostsExcludingAutoTax(period);
            const autoTaxCents = getAutoPagarmeTaxCents(period.label, pagarmeCents);
            const otherCostsCents = manualCostsCents + autoTaxCents;
            const totalCosts = period.affiliateCostCents + otherCostsCents;
            const profit = totalRevenue - totalCosts;
            const visibleManualCosts = pagarmeOnly
              ? period.manualCosts.filter((c) => c.category !== "Impostos")
              : period.manualCosts;
            const costCategories = pagarmeOnly
              ? COST_CATEGORIES.filter((c) => c !== "Impostos")
              : COST_CATEGORIES;
            const isExpanded = expandedPeriod === period.label;
            const isCurrent = period.label === currentPeriod;
            const isLoadingRev = loadingRevenue[period.label];
            const hasRevData = period.revenueCached;
            const affiliatePercent = totalRevenue > 0 ? ((period.affiliateCostCents / totalRevenue) * 100).toFixed(1) : "0";
            const marginPercent = totalRevenue > 0 ? ((profit / totalRevenue) * 100).toFixed(1) : "0";

            return (
              <Card key={period.label} noPadding>
                <button
                  onClick={() => setExpandedPeriod(isExpanded ? null : period.label)}
                  className="w-full p-4 flex items-center justify-between hover:bg-zinc-50 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <div className={cn("h-9 w-9 rounded-lg flex items-center justify-center", isCurrent ? "bg-primary-100" : "bg-zinc-100")}>
                      <BarChart3 className={cn("h-4 w-4", isCurrent ? "text-primary-600" : "text-zinc-600")} />
                    </div>
                    <div className="text-left">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-zinc-900">
                          {formatLabels[period.label] || period.label}
                        </p>
                        {isCurrent && <Badge variant="primary" size="sm">Atual</Badge>}
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        {new Date(period.startDate + "T12:00:00").toLocaleDateString("pt-BR")} — {new Date(period.endDate + "T12:00:00").toLocaleDateString("pt-BR")}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    {isLoadingRev ? (
                      <div className="flex items-center gap-2 text-zinc-400">
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        <span className="text-xs hidden sm:inline">Buscando...</span>
                      </div>
                    ) : hasRevData ? (
                      <div className="hidden sm:flex items-center gap-6 text-right">
                        <div>
                          <p className="text-[10px] text-zinc-400">Faturamento</p>
                          <p className="text-sm font-semibold text-success-600">{formatCurrency(totalRevenue / 100)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-400">Custos</p>
                          <p className="text-sm font-semibold text-error-600">{formatCurrency(totalCosts / 100)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-400">Lucro</p>
                          <p className={cn("text-sm font-semibold", profit >= 0 ? "text-primary-600" : "text-error-600")}>
                            {formatCurrency(profit / 100)}
                          </p>
                        </div>
                        <Badge variant={profit >= 0 ? "success" : "error"} size="sm">
                          {marginPercent}% margem
                        </Badge>
                      </div>
                    ) : (
                      <div className="hidden sm:flex items-center gap-4 text-right">
                        <div>
                          <p className="text-[10px] text-zinc-400">Custos afiliados</p>
                          <p className="text-sm font-semibold text-warning-600">{formatCurrency(period.affiliateCostCents / 100)}</p>
                        </div>
                        <Badge variant="default" size="sm">Faturamento pendente</Badge>
                      </div>
                    )}
                    {isExpanded
                      ? <ChevronDown className="h-4 w-4 text-zinc-400" />
                      : <ChevronRight className="h-4 w-4 text-zinc-400" />}
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-zinc-100 p-4 space-y-4">
                    {!hasRevData && !isLoadingRev && (
                      <div className="flex items-center justify-center py-3 px-4 rounded-lg bg-amber-50 border border-amber-200">
                        <p className="text-sm text-amber-700 mr-3">Faturamento ainda não carregado.</p>
                        <Button
                          size="xs"
                          variant="secondary"
                          icon={RefreshCw}
                          onClick={() => fetchRevenue(period.label)}
                        >
                          Buscar agora
                        </Button>
                      </div>
                    )}

                    {isLoadingRev && (
                      <div className="flex items-center justify-center gap-2 py-4 text-zinc-500">
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span className="text-sm">
                          {pagarmeOnly
                            ? "Buscando faturamento (PagarMe)..."
                            : "Buscando faturamento (Stripe, AbacatePay e PagarMe)..."}
                        </span>
                      </div>
                    )}

                    <div className={cn(
                      "grid grid-cols-1 gap-3",
                      pagarmeOnly
                        ? showPaddle
                          ? "sm:grid-cols-3"
                          : "sm:grid-cols-2"
                        : "sm:grid-cols-2 lg:grid-cols-4"
                    )}>
                      {!pagarmeOnly && (
                        <>
                          <div className={cn("p-3 rounded-lg border", hasRevData ? "bg-success-50 border-success-100" : "bg-zinc-50 border-zinc-200")}>
                            <p className={cn("text-[10px] font-medium uppercase tracking-wider", hasRevData ? "text-success-600" : "text-zinc-400")}>
                              Stripe (USD &rarr; BRL)
                            </p>
                            {hasRevData ? (
                              <>
                                <p className="text-lg font-bold text-success-700 mt-1">
                                  {formatCurrency(stripeBrl / 100)}
                                </p>
                                <p className="text-[10px] text-success-500 mt-0.5">
                                  US$ {(period.stripeRevenueUsdCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                                  {rate > 0 && ` × R$ ${rate.toFixed(2)}`}
                                </p>
                              </>
                            ) : (
                              <p className="text-lg font-bold text-zinc-300 mt-1">—</p>
                            )}
                          </div>
                          <div className={cn("p-3 rounded-lg border relative", hasRevData ? "bg-emerald-50 border-emerald-100" : "bg-zinc-50 border-zinc-200")}>
                            <div className="flex items-center justify-between">
                              <p className={cn("text-[10px] font-medium uppercase tracking-wider", hasRevData ? "text-emerald-600" : "text-zinc-400")}>AbacatePay</p>
                              {editingAbacate !== period.label ? (
                                <button
                                  onClick={() => {
                                    setEditingAbacate(period.label);
                                    setAbacateInput(period.abacateRevenueCents > 0 ? (period.abacateRevenueCents / 100).toFixed(2) : "");
                                  }}
                                  className="p-0.5 rounded hover:bg-emerald-100 text-emerald-400 hover:text-emerald-600 transition-colors"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                              ) : (
                                <button
                                  onClick={() => handleSaveAbacate(period.label)}
                                  className="p-0.5 rounded hover:bg-emerald-100 text-emerald-600 transition-colors"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            {editingAbacate === period.label ? (
                              <div className="mt-1 flex items-center gap-1">
                                <span className="text-sm font-bold text-emerald-700">R$</span>
                                <input
                                  type="number"
                                  step="0.01"
                                  value={abacateInput}
                                  onChange={(e) => setAbacateInput(e.target.value)}
                                  onKeyDown={(e) => e.key === "Enter" && handleSaveAbacate(period.label)}
                                  className="w-full text-lg font-bold text-emerald-700 bg-white border border-emerald-200 rounded px-2 py-0.5 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                                  autoFocus
                                />
                              </div>
                            ) : (
                              <p className={cn("text-lg font-bold mt-1", hasRevData || period.abacateRevenueCents > 0 ? "text-emerald-700" : "text-zinc-300")}>
                                {period.abacateRevenueCents > 0 ? formatCurrency(period.abacateRevenueCents / 100) : hasRevData ? "R$ 0,00" : "—"}
                              </p>
                            )}
                          </div>
                        </>
                      )}
                      <div className={cn("p-3 rounded-lg border", hasRevData ? "bg-violet-50 border-violet-100" : "bg-zinc-50 border-zinc-200")}>
                        <p className={cn("text-[10px] font-medium uppercase tracking-wider", hasRevData ? "text-violet-600" : "text-zinc-400")}>
                          PagarMe (líquido)
                        </p>
                        {hasRevData ? (
                          <>
                            <p className={cn("text-lg font-bold mt-1", pagarmeCents > 0 ? "text-violet-700" : "text-zinc-300")}>
                              {pagarmeCents > 0 ? formatCurrency(pagarmeCents / 100) : "R$ 0,00"}
                            </p>
                            <p className="text-[10px] text-violet-500 mt-0.5">
                              {pagarmeUsesUniversalD8(period.label)
                                ? "D+8 (todos os métodos) · já com taxa Guru"
                                : "Pix D+1 / Cartão D+8 · já com taxa Guru"}
                            </p>
                          </>
                        ) : (
                          <p className="text-lg font-bold text-zinc-300 mt-1">—</p>
                        )}
                      </div>
                      {showPaddle && (
                        <div className={cn("p-3 rounded-lg border relative", hasRevData || paddleCents > 0 ? "bg-sky-50 border-sky-100" : "bg-zinc-50 border-zinc-200")}>
                          <div className="flex items-center justify-between">
                            <p className={cn("text-[10px] font-medium uppercase tracking-wider", hasRevData || paddleCents > 0 ? "text-sky-600" : "text-zinc-400")}>
                              Paddle (Payoneer)
                            </p>
                            {editingPaddle !== period.label ? (
                              <button
                                onClick={() => {
                                  setEditingPaddle(period.label);
                                  setPaddleInput(paddleCents > 0 ? (paddleCents / 100).toFixed(2) : "");
                                }}
                                className="p-0.5 rounded hover:bg-sky-100 text-sky-400 hover:text-sky-600 transition-colors"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            ) : (
                              <button
                                onClick={() => handleSavePaddle(period.label)}
                                className="p-0.5 rounded hover:bg-sky-100 text-sky-600 transition-colors"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          {editingPaddle === period.label ? (
                            <div className="mt-1 flex items-center gap-1">
                              <span className="text-sm font-bold text-sky-700">R$</span>
                              <input
                                type="number"
                                step="0.01"
                                value={paddleInput}
                                onChange={(e) => setPaddleInput(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && handleSavePaddle(period.label)}
                                className="w-full text-lg font-bold text-sky-700 bg-white border border-sky-200 rounded px-2 py-0.5 focus:outline-none focus:ring-1 focus:ring-sky-400"
                                autoFocus
                              />
                            </div>
                          ) : (
                            <>
                              <p className={cn("text-lg font-bold mt-1", paddleCents > 0 ? "text-sky-700" : hasRevData ? "text-zinc-300" : "text-zinc-300")}>
                                {paddleCents > 0 ? formatCurrency(paddleCents / 100) : hasRevData ? "R$ 0,00" : "—"}
                              </p>
                              <p className="text-[10px] text-sky-500 mt-0.5">Manual · D+30 Payoneer</p>
                            </>
                          )}
                        </div>
                      )}
                      <div className="p-3 rounded-lg bg-warning-50 border border-warning-100">
                        <p className="text-[10px] font-medium text-warning-600 uppercase tracking-wider">
                          Afiliados {hasRevData && totalRevenue > 0 ? `(${affiliatePercent}%)` : ""}
                        </p>
                        <p className="text-lg font-bold text-warning-700 mt-1">
                          {formatCurrency(period.affiliateCostCents / 100)}
                        </p>
                      </div>
                    </div>

                    {hasRevData && !isLoadingRev && (
                      <div className="flex justify-end">
                        <Button size="xs" variant="ghost" icon={RefreshCw} onClick={() => fetchRevenue(period.label)}>
                          {isCurrent ? "Atualizar faturamento" : "Recalcular faturamento"}
                        </Button>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-sm font-semibold text-zinc-700">Custos manuais</h4>
                        <Button
                          size="xs" variant="secondary" icon={Plus}
                          onClick={() => {
                            setAddingTo(addingTo === period.label ? null : period.label);
                            setNewDescription(""); setNewAmount("");
                          }}
                        >
                          Adicionar
                        </Button>
                      </div>

                      {addingTo === period.label && (() => {
                        const isTax = newCategory === "Impostos";
                        const abacateBase = pagarmeOnly ? 0 : period.abacateRevenueCents;
                        const pagarmeBase = period.pagarmeRevenueCents || 0;
                        const aPct = parseFloat(taxAbacatePct || "0");
                        const pPct = parseFloat(taxPagarmePct || "0");
                        const abacateTax = Math.round(abacateBase * aPct / 100);
                        const pagarmeTax = Math.round(pagarmeBase * pPct / 100);
                        const taxTotal = abacateTax + pagarmeTax;
                        const canSaveTax = isTax && taxTotal > 0;

                        return (
                          <div className="p-3 mb-3 border border-zinc-200 rounded-lg bg-zinc-50 space-y-3">
                            {isTax ? (
                              <>
                                <div className={cn(
                                  "grid grid-cols-1 gap-3",
                                  pagarmeOnly ? "sm:grid-cols-2" : "sm:grid-cols-3"
                                )}>
                                  <Select
                                    value={newCategory}
                                    onChange={(e) => { setNewCategory(e.target.value); setNewAmount(""); setNewDescription(""); }}
                                    options={costCategories.map((c) => ({ value: c, label: c }))}
                                  />
                                  {!pagarmeOnly && (
                                    <div>
                                      <label className="block text-[10px] font-medium text-zinc-500 uppercase tracking-wider mb-1">% sobre AbacatePay</label>
                                      <Input
                                        type="number"
                                        step="0.01"
                                        value={taxAbacatePct}
                                        onChange={(e) => setTaxAbacatePct(e.target.value)}
                                      />
                                    </div>
                                  )}
                                  <div>
                                    <label className="block text-[10px] font-medium text-zinc-500 uppercase tracking-wider mb-1">% sobre PagarMe</label>
                                    <Input
                                      type="number"
                                      step="0.01"
                                      value={taxPagarmePct}
                                      onChange={(e) => setTaxPagarmePct(e.target.value)}
                                    />
                                  </div>
                                </div>
                                <div className="space-y-1 text-[11px] text-zinc-500">
                                  {!hasRevData && (
                                    <p className="text-amber-600">Carregue o faturamento primeiro para calcular impostos</p>
                                  )}
                                  {hasRevData && abacateBase === 0 && pagarmeBase === 0 && (
                                    <p className="text-zinc-400">
                                      {pagarmeOnly
                                        ? "Nenhum saque PagarMe neste período"
                                        : "Nenhum saque AbacatePay/PagarMe neste período"}
                                    </p>
                                  )}
                                  {abacateBase > 0 && (
                                    <p>
                                      {aPct}% sobre AbacatePay {formatCurrency(abacateBase / 100)} = <span className="font-semibold text-error-600">{formatCurrency(abacateTax / 100)}</span>
                                    </p>
                                  )}
                                  {pagarmeBase > 0 && (
                                    <p>
                                      {pPct}% sobre PagarMe {formatCurrency(pagarmeBase / 100)} = <span className="font-semibold text-error-600">{formatCurrency(pagarmeTax / 100)}</span>
                                    </p>
                                  )}
                                  {taxTotal > 0 && (
                                    <p className="pt-1 border-t border-zinc-200">
                                      Total imposto: <span className="font-bold text-error-600">{formatCurrency(taxTotal / 100)}</span>
                                    </p>
                                  )}
                                </div>
                              </>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <Select
                                  value={newCategory}
                                  onChange={(e) => { setNewCategory(e.target.value); setNewAmount(""); setNewDescription(""); }}
                                  options={costCategories.map((c) => ({ value: c, label: c }))}
                                />
                                <Input placeholder="Descrição (opcional)" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
                                <Input placeholder="Valor (R$)" type="number" step="0.01" value={newAmount} onChange={(e) => setNewAmount(e.target.value)} />
                              </div>
                            )}
                            <div className="flex justify-end gap-2">
                              <Button size="xs" variant="ghost" onClick={() => setAddingTo(null)}>Cancelar</Button>
                              <Button
                                size="xs"
                                loading={saving}
                                onClick={() => handleAddCost(period.label)}
                                disabled={isTax ? !canSaveTax : (!newAmount || parseFloat(newAmount) <= 0)}
                              >
                                Salvar
                              </Button>
                            </div>
                          </div>
                        );
                      })()}

                      {visibleManualCosts.length === 0 && autoTaxCents === 0 && addingTo !== period.label ? (
                        <p className="text-xs text-zinc-400 py-2">Nenhum custo neste período</p>
                      ) : (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Categoria</TableHead>
                              <TableHead>Descrição</TableHead>
                              <TableHead className="text-right">Valor</TableHead>
                              <TableHead className="w-10"></TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {visibleManualCosts.map((cost) => (
                              <TableRow key={cost.id}>
                                <TableCell><Badge variant="default" size="sm">{cost.category}</Badge></TableCell>
                                <TableCell className="text-sm text-zinc-600">{cost.description || "—"}</TableCell>
                                <TableCell className="text-right text-sm font-medium text-error-600">{formatCurrency(cost.amount_cents / 100)}</TableCell>
                                <TableCell>
                                  <button
                                    onClick={() => handleDeleteCost(cost.id)}
                                    disabled={deleting === cost.id}
                                    className="p-1 rounded hover:bg-error-50 text-zinc-400 hover:text-error-600 transition-colors disabled:opacity-50"
                                  >
                                    {deleting === cost.id ? <X className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                                  </button>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}

                      {autoTaxCents > 0 && (
                        <div className="rounded-lg bg-orange-100 border border-orange-200 p-2.5 mt-2">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Badge variant="warning" size="sm">Impostos</Badge>
                              <span className="text-sm text-orange-800">
                                Imposto · {AUTO_TAX_PAGARME_PERCENT}% do faturamento PagarMe
                              </span>
                            </div>
                            <span className="text-sm font-bold text-orange-800">
                              {formatCurrency(autoTaxCents / 100)}
                            </span>
                          </div>
                        </div>
                      )}

                      {otherCostsCents > 0 && (
                        <div className="flex justify-end pt-2 border-t border-zinc-100 mt-2">
                          <p className="text-xs text-zinc-500">
                            {autoTaxCents > 0 && manualCostsCents > 0 ? (
                              <>
                                Custos manuais: <span className="font-semibold text-error-600">{formatCurrency(manualCostsCents / 100)}</span>
                                {" · "}
                                Imposto: <span className="font-semibold text-orange-700">{formatCurrency(autoTaxCents / 100)}</span>
                                {" · "}
                                Total outros custos: <span className="font-semibold text-error-600">{formatCurrency(otherCostsCents / 100)}</span>
                              </>
                            ) : (
                              <>
                                Total outros custos: <span className="font-semibold text-error-600">{formatCurrency(otherCostsCents / 100)}</span>
                              </>
                            )}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="p-3 rounded-lg bg-zinc-900 text-white">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center">
                        <div>
                          <p className="text-[10px] text-zinc-400 uppercase">Faturamento</p>
                          <p className={cn("text-base font-bold mt-0.5", hasRevData ? "text-success-400" : "text-zinc-500")}>
                            {hasRevData ? formatCurrency(totalRevenue / 100) : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-400 uppercase">Afiliados</p>
                          <p className="text-base font-bold text-warning-400 mt-0.5">-{formatCurrency(period.affiliateCostCents / 100)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-400 uppercase">Outros custos</p>
                          <p className="text-base font-bold text-error-400 mt-0.5">-{formatCurrency(otherCostsCents / 100)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-400 uppercase">Lucro</p>
                          <p className={cn("text-base font-bold mt-0.5", !hasRevData ? "text-zinc-500" : profit >= 0 ? "text-white" : "text-error-400")}>
                            {hasRevData ? formatCurrency(profit / 100) : "—"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Distribuição de Lucro */}
                    {hasRevData && profit !== 0 && (() => {
                      const shares = getProfitShares(period.label);
                      const costShares = shares.filter((s) => s.isCost);
                      const costShareTotal = costShares.reduce(
                        (sum, s) => sum + Math.round(profit * s.percent / 100),
                        0
                      );
                      const distributableProfit = profit - costShareTotal;
                      const profitShares = shares.filter((s) => !s.isCost);

                      return (
                        <div className="p-3 rounded-lg border border-zinc-200 bg-zinc-50 space-y-2">
                          <p className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">Distribuição do Lucro</p>
                          <div className="space-y-1.5">
                            {costShares.length > 0 && (
                              <div className="rounded-lg bg-violet-100 border border-violet-200 p-2.5 space-y-1.5">
                                <p className="text-[10px] font-semibold text-violet-700 uppercase tracking-wider">Custos sobre lucro</p>
                                {costShares.map((s) => {
                                  const val = Math.round(profit * s.percent / 100);
                                  return (
                                    <div key={s.name} className="flex items-center justify-between py-1 px-2 rounded bg-white/70 border border-violet-200">
                                      <div className="flex items-center gap-2">
                                        <span className="text-xs font-medium text-violet-800">{s.name}</span>
                                        <Badge variant="default" size="sm">{s.percent}% do lucro</Badge>
                                      </div>
                                      <span className="text-sm font-bold text-violet-800">-{formatCurrency(val / 100)}</span>
                                    </div>
                                  );
                                })}
                                <div className="flex items-center justify-between pt-1.5 border-t border-violet-200">
                                  <p className="text-[10px] text-violet-600">
                                    Total abatido: <span className="font-semibold">-{formatCurrency(costShareTotal / 100)}</span>
                                  </p>
                                  <p className="text-[10px] text-violet-600">
                                    Lucro distribuível: <span className="font-semibold">{formatCurrency(distributableProfit / 100)}</span>
                                  </p>
                                </div>
                              </div>
                            )}
                            {profitShares.map((s) => {
                              const val = Math.round(distributableProfit * s.percent / 100);
                              return (
                                <div key={s.name} className="flex items-center justify-between py-1.5 px-2 rounded bg-white border border-zinc-100">
                                  <div className="flex items-center gap-2">
                                    <div className="h-6 w-6 rounded-full bg-primary-100 flex items-center justify-center">
                                      <span className="text-[10px] font-bold text-primary-600">{s.name[0]}</span>
                                    </div>
                                    <span className="text-sm font-medium text-zinc-700">{s.name}</span>
                                    <span className="text-[10px] text-zinc-400">{s.percent}%</span>
                                  </div>
                                  <span className={cn("text-sm font-bold", val >= 0 ? "text-success-600" : "text-error-600")}>
                                    {formatCurrency(val / 100)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}
