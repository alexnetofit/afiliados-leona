"use client";

import { useState, useMemo } from "react";
import { useAppData } from "@/contexts";
import { createClient } from "@/lib/supabase/client";
import { Header } from "@/components/layout/header";
import {
  Card, Badge, MetricCard, LoadingScreen,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, EmptyState,
} from "@/components/ui/index";
import { Wallet, Clock, CheckCircle, ChevronDown, ChevronRight, Banknote, AlertCircle, X } from "lucide-react";
import {
  formatCurrency,
  cn,
  isWithinPaymentHistoryWindow,
  PAYMENT_HISTORY_MONTHS,
} from "@/lib/utils";
import { applyWithdrawCoverage, partnerWithdrawLabel } from "@/lib/withdraw-balance";
import { isTopAffiliateEmail } from "@/lib/top-affiliate";

interface PaymentGroup {
  dateKey: string;
  dateLabel: string;
  totalCents: number;
  status: "paid" | "available" | "pending";
  transactions: Array<{
    id: string;
    description: string | null;
    commission_amount_cents: number;
    paid_at: string | null;
    customerName: string | null;
  }>;
}

interface WithdrawResult {
  success: boolean;
  ownerName?: string;
  bankName?: string;
  error?: string;
}

export default function PagamentosPage() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, affiliate, transactions, payouts, subscriptions, withdrawnDateLabels, withdrawBalance, isLoading, isInitialized } = useAppData();
  // Só a Renata: um botão no card de cima. Os outros parceiros seguem com o botão da liberação.
  const singleCardWithdraw = isTopAffiliateEmail(user?.email);
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [withdrawingGroup, setWithdrawingGroup] = useState<string | null>(null);
  const [localWithdrawn, setLocalWithdrawn] = useState<Map<string, { status: string; paid_at: string | null; amount_text: string | null }>>(new Map());

  const withdrawnGroups = useMemo(() => {
    const merged = new Map(withdrawnDateLabels);
    localWithdrawn.forEach((val, key) => {
      merged.set(key, val);
    });
    return merged;
  }, [withdrawnDateLabels, localWithdrawn]);

  const canRequestWithdraw = (dateLabel: string): boolean => {
    const w = withdrawnGroups.get(dateLabel);
    if (!w) return true;
    return w.status === "failed";
  };

  const syncWithdrawStatus = async () => {
    if (!affiliate?.id) return;
    try {
      const res = await fetch(`/api/withdraw/status?affiliateId=${affiliate.id}`);
      if (!res.ok) return;
      const data = await res.json();
      const withdraws = data.withdraws || {};
      setLocalWithdrawn((prev) => {
        const next = new Map(prev);
        for (const [label, val] of Object.entries(withdraws)) {
          next.set(
            label,
            val as { status: string; paid_at: string | null; amount_text: string | null }
          );
        }
        return next;
      });
    } catch {
      // silently fail
    }
  };

  // PIX input modal (first-time setup)
  const [pixModalGroup, setPixModalGroup] = useState<PaymentGroup | null>(null);
  const [pixKey, setPixKey] = useState("");
  const [savingPix, setSavingPix] = useState(false);

  // Confirmation modal
  const [confirmGroup, setConfirmGroup] = useState<PaymentGroup | null>(null);

  // Result feedback
  const [withdrawResult, setWithdrawResult] = useState<WithdrawResult | null>(null);

  const supabase = createClient();

  const hasPixKey = !!affiliate?.payout_pix_key;

  const handleWithdrawClick = (group: PaymentGroup) => {
    if (hasPixKey) {
      setConfirmGroup(group);
    } else {
      setPixKey("");
      setPixModalGroup(group);
    }
  };

  const handleSavePixKey = async () => {
    if (!pixKey.trim()) return;
    if (!pixModalGroup || !affiliate) return;

    setSavingPix(true);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from("affiliates") as any).update({
        payout_pix_key: pixKey.trim(),
      }).eq("id", affiliate.id);

      affiliate.payout_pix_key = pixKey.trim();

      setPixModalGroup(null);
      setConfirmGroup(pixModalGroup);
    } catch {
      // silently fail
    } finally {
      setSavingPix(false);
    }
  };

  const WITHDRAW_FEE_CENTS = 200;

  const handleConfirmWithdraw = async () => {
    if (!confirmGroup || !affiliate) return;

    const currentPixKey = affiliate.payout_pix_key;
    if (!currentPixKey) return;

    const withdrawableCents = getWithdrawableCents(confirmGroup);
    const netCents = withdrawableCents - WITHDRAW_FEE_CENTS;
    if (netCents <= 0) return;

    setWithdrawingGroup(confirmGroup.dateKey);
    setConfirmGroup(null);

    try {
      const res = await fetch("/api/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Afiliado, nome e chave PIX são resolvidos pela sessão no servidor.
        body: JSON.stringify({
          amount: formatCurrency(withdrawableCents / 100),
          amountCents: netCents,
          dateLabel: confirmGroup.dateLabel,
        }),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        setLocalWithdrawn(prev => {
          const next = new Map(prev);
          const status = data.duplicate ? (withdrawnGroups.get(confirmGroup.dateLabel)?.status || "processing") : "processing";
          next.set(confirmGroup.dateLabel, {
            status,
            paid_at: withdrawnGroups.get(confirmGroup.dateLabel)?.paid_at ?? null,
            amount_text: formatCurrency(withdrawableCents / 100),
          });
          // O saque do card leva o saldo inteiro. As outras liberações ainda
          // disponíveis ficam reservadas juntas, sem repetir o valor sacado.
          if (singleCardWithdraw) {
            for (const group of coveredPaymentGroups) {
              if (group.status !== "available" || group.dateLabel === confirmGroup.dateLabel) continue;
              next.set(group.dateLabel, {
                status,
                paid_at: null,
                amount_text: null,
              });
            }
          }
          return next;
        });
        setWithdrawResult({
          success: true,
          ownerName: data.ownerName,
          bankName: data.bankName,
        });
      } else {
        await syncWithdrawStatus();
        setWithdrawResult({
          success: false,
          error: data.error || "Erro ao processar saque",
        });
      }
    } catch {
      await syncWithdrawStatus();
      setWithdrawResult({
        success: false,
        error: "Erro de conexão. Tente novamente.",
      });
    } finally {
      await syncWithdrawStatus();
      setWithdrawingGroup(null);
    }
  };

  // Map subscription_id -> customer_name
  const subscriptionNames = useMemo(() => {
    const map = new Map<string, string>();
    (subscriptions || []).forEach((sub) => {
      if (sub.id && sub.customer_name) {
        map.set(sub.id, sub.customer_name);
      }
    });
    return map;
  }, [subscriptions]);

  // Build payout months that were paid
  const paidMonths = useMemo(() => {
    const set = new Set<string>();
    (payouts || []).forEach((p) => {
      if (p.status === "paid") {
        set.add(p.month);
      }
    });
    return set;
  }, [payouts]);

  // Group all transactions (commissions + refunds/disputes) by available_at date
  const paymentGroups = useMemo((): PaymentGroup[] => {
    const allTxs = (transactions || []).filter(t => t.available_at);
    
    const groups = new Map<string, PaymentGroup>();
    const now = new Date();

    allTxs.forEach(tx => {
      const availDate = new Date(tx.available_at!);
      const brtDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(availDate);
      const dateKey = brtDate;
      
      if (!groups.has(dateKey)) {
        const dateLabel = availDate.toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          timeZone: "America/Sao_Paulo",
        });
        
        const monthKey = dateKey.slice(0, 7);
        const isPaid = paidMonths.has(monthKey);
        const isAvailable = availDate <= now;

        groups.set(dateKey, {
          dateKey,
          dateLabel,
          totalCents: 0,
          status: isPaid ? "paid" : isAvailable ? "available" : "pending",
          transactions: [],
        });
      }

      const group = groups.get(dateKey)!;
      group.totalCents += tx.commission_amount_cents;

      const customerName = tx.subscription_id
        ? subscriptionNames.get(tx.subscription_id) || null
        : null;

      group.transactions.push({
        id: tx.id,
        description: tx.description,
        commission_amount_cents: tx.commission_amount_cents,
        paid_at: tx.paid_at,
        customerName,
      });
    });

    return Array.from(groups.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [transactions, paidMonths, subscriptionNames]);

  const coveredPaymentGroups = useMemo(
    () => applyWithdrawCoverage(paymentGroups, withdrawBalance?.saldoDisponivelCents),
    [paymentGroups, withdrawBalance?.saldoDisponivelCents]
  );

  const visiblePaymentGroups = useMemo(
    () => coveredPaymentGroups.filter((g) => isWithinPaymentHistoryWindow(g.dateKey)),
    [coveredPaymentGroups]
  );

  const primaryWithdrawGroup = useMemo(() => {
    return (
      coveredPaymentGroups.find(
        (g) =>
          g.status === "available" &&
          (!withdrawnGroups.has(g.dateLabel) ||
            withdrawnGroups.get(g.dateLabel)?.status === "failed")
      ) ?? null
    );
  }, [coveredPaymentGroups, withdrawnGroups]);

  const primaryWithdrawVisible =
    !!primaryWithdrawGroup &&
    isWithinPaymentHistoryWindow(primaryWithdrawGroup.dateKey);

  // Summary metrics
  const labelOf = (g: PaymentGroup) =>
    partnerWithdrawLabel(g.status, withdrawnGroups.get(g.dateLabel)?.status);
  const totalPaid = coveredPaymentGroups
    .filter((g) => {
      const label = labelOf(g);
      return label === "aprovado" || label === "pago";
    })
    .reduce((sum, g) => sum + g.totalCents, 0);
  const totalAvailableBuckets = coveredPaymentGroups
    .filter((g) => labelOf(g) === "disponivel")
    .reduce((sum, g) => sum + g.totalCents, 0);
  const totalPending = coveredPaymentGroups
    .filter((g) => labelOf(g) === "pendente" || labelOf(g) === "aguardando_liberacao")
    .reduce((sum, g) => sum + g.totalCents, 0);

  // Saldo "real": vem do backend (líquido liberado - sacado) e desconta saques
  // anteriores cujo amount_text foi gravado em valor bruto antes do recálculo
  // automático da taxa do gateway (~7%). Quando há ajuste pendente, exibimos
  // o líquido real ao invés da soma bruta dos buckets pra evitar o "click
  // frustrante" no botão Solicitar Saque.
  const saldoRealCents = withdrawBalance?.saldoDisponivelCents ?? totalAvailableBuckets;
  const saldoMenorQueBuckets =
    saldoRealCents + 50 < totalAvailableBuckets && totalAvailableBuckets > 0;
  const totalAvailable = Math.max(saldoRealCents, 0);
  const totalRecebido = withdrawBalance?.recebidoCents ?? totalPaid;

  const showHiddenBalanceWithdraw =
    !singleCardWithdraw &&
    !!primaryWithdrawGroup &&
    !primaryWithdrawVisible &&
    totalAvailable > WITHDRAW_FEE_CENTS;

  const showTopCardWithdraw =
    singleCardWithdraw &&
    !!primaryWithdrawGroup &&
    totalAvailable > WITHDRAW_FEE_CENTS;

  const getWithdrawableCents = (group: PaymentGroup): number => {
    if (group.status !== "available") return group.totalCents;
    if (withdrawnGroups.get(group.dateLabel)?.status === "paid") return group.totalCents;
    const saldo = withdrawBalance?.saldoDisponivelCents;
    if (saldo == null) return group.totalCents;
    if (primaryWithdrawGroup?.dateKey === group.dateKey) {
      return Math.max(saldo, 0);
    }
    return Math.min(group.totalCents, Math.max(saldo, 0));
  };

  const canWithdrawFromGroup = (group: PaymentGroup): boolean => {
    if (!canRequestWithdraw(group.dateLabel)) return false;
    if (group.status !== "available") return false;
    return primaryWithdrawGroup?.dateKey === group.dateKey;
  };

  if (isLoading && !isInitialized) {
    return <LoadingScreen message="Carregando pagamentos..." />;
  }

  const toggleGroup = (dateKey: string) => {
    setExpandedGroup(expandedGroup === dateKey ? null : dateKey);
  };

  const getStatusBadge = (status: PaymentGroup["status"]) => {
    switch (status) {
      case "paid":
        return <Badge variant="success" size="sm">Pago</Badge>;
      case "available":
        return <Badge variant="warning" size="sm">Disponível</Badge>;
      case "pending":
        return <Badge variant="default" size="sm">Pendente</Badge>;
    }
  };

  const getStatusIcon = (status: PaymentGroup["status"]) => {
    switch (status) {
      case "paid":
        return <CheckCircle className="h-4 w-4 text-success-600" />;
      case "available":
        return <Banknote className="h-4 w-4 text-warning-600" />;
      case "pending":
        return <Clock className="h-4 w-4 text-zinc-400" />;
    }
  };

  return (
    <>
      <Header
        title="Pagamentos"
        description="Histórico de comissões por data de recebimento"
        onMenuClick={() => setSidebarOpen(!sidebarOpen)}
      />

      <div className="flex-1 p-4 lg:p-5">
        <div className="max-w-[1200px] mx-auto space-y-4">

          {/* Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 lg:grid-cols-3">
            <MetricCard
              icon={CheckCircle}
              label="Total recebido"
              value={formatCurrency(totalRecebido / 100)}
              color="success"
            />
            {singleCardWithdraw ? (
              <Card>
                <div className="flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0 bg-warning-50 text-warning-600">
                    <Banknote className="h-4.5 w-4.5" strokeWidth={2} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-zinc-500 truncate mb-0.5">Disponível para saque</p>
                    <p className="text-lg font-semibold text-zinc-900 tracking-tight truncate">
                      {formatCurrency(totalAvailable / 100)}
                    </p>
                    {showTopCardWithdraw && primaryWithdrawGroup && (
                      <button
                        onClick={() => handleWithdrawClick(primaryWithdrawGroup)}
                        disabled={withdrawingGroup === primaryWithdrawGroup.dateKey}
                        className="mt-3 px-4 py-2 text-xs font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 rounded-full transition-colors"
                      >
                        {withdrawingGroup === primaryWithdrawGroup.dateKey ? "Processando..." : "Solicitar Saque"}
                      </button>
                    )}
                  </div>
                </div>
              </Card>
            ) : (
              <MetricCard
                icon={Banknote}
                label="Disponível para saque"
                value={formatCurrency(totalAvailable / 100)}
                color="warning"
              />
            )}
            <MetricCard
              icon={Clock}
              label="Pendente"
              value={formatCurrency(totalPending / 100)}
              color="default"
            />
          </div>

          {saldoMenorQueBuckets && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex gap-3">
              <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm text-amber-900 space-y-1">
                <p className="font-semibold">Saldo disponível menor que o período liberado</p>
                <p>
                  A soma dos períodos liberados na lista é {formatCurrency(totalAvailableBuckets / 100)},
                  mas seu saldo real para saque é {formatCurrency(totalAvailable / 100)}.
                  Isso pode ocorrer por ajustes de comissão (reatribuição a outro parceiro),
                  estornos ou diferenças de saques anteriores.
                </p>
                <p className="text-xs text-amber-700 pt-1">
                  Ao solicitar saque, usamos automaticamente o valor correto ({formatCurrency(totalAvailable / 100)}).
                </p>
              </div>
            </div>
          )}

          {/* Payment Groups */}
          <Card>
            <div className="mb-4">
              <h3 className="text-sm font-semibold text-zinc-900">Histórico de pagamentos</h3>
              <p className="text-xs text-zinc-500">
                {visiblePaymentGroups.length} período(s) · últimos {PAYMENT_HISTORY_MONTHS} meses
              </p>
            </div>

            {showHiddenBalanceWithdraw && primaryWithdrawGroup && (
              <div className="mb-4 rounded-lg border border-purple-200 bg-purple-50 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-purple-900">Saldo disponível para saque</p>
                  <p className="text-xs text-purple-700">
                    Inclui liberações anteriores aos últimos {PAYMENT_HISTORY_MONTHS} meses exibidos abaixo.
                  </p>
                </div>
                <button
                  onClick={() => handleWithdrawClick(primaryWithdrawGroup)}
                  disabled={withdrawingGroup === primaryWithdrawGroup.dateKey}
                  className="px-4 py-2 text-xs font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 rounded-full transition-colors whitespace-nowrap"
                >
                  {withdrawingGroup === primaryWithdrawGroup.dateKey
                    ? "Processando..."
                    : `Solicitar Saque · ${formatCurrency(getWithdrawableCents(primaryWithdrawGroup) / 100)}`}
                </button>
              </div>
            )}

            {visiblePaymentGroups.length === 0 ? (
              <EmptyState
                icon={Wallet}
                title="Nenhum pagamento"
                description="Suas comissões aparecerão aqui conforme forem liberadas"
              />
            ) : (
              <div className="space-y-2">
                {visiblePaymentGroups.map((group) => (
                  <div key={group.dateKey} className="border border-zinc-200 rounded-lg overflow-hidden">
                    {/* Group Header */}
                    <button
                      onClick={() => toggleGroup(group.dateKey)}
                      className={cn(
                        "w-full flex items-center justify-between p-3",
                        "hover:bg-zinc-50 transition-colors",
                        expandedGroup === group.dateKey && "bg-zinc-50"
                      )}
                    >
                      <div className="flex items-center gap-3">
                        {(() => {
                          const label = partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status);
                          if (label === "aprovado" || label === "pago") {
                            return <CheckCircle className="h-4 w-4 text-success-600" />;
                          }
                          if (label === "pendente") {
                            return <Clock className="h-4 w-4 text-amber-500" />;
                          }
                          if (label === "falhou") {
                            return <AlertCircle className="h-4 w-4 text-red-500" />;
                          }
                          return getStatusIcon(group.status);
                        })()}
                        <div className="text-left">
                          <p className="text-sm font-medium text-zinc-900">
                            Liberação {group.dateLabel}
                          </p>
                          <p className="text-xs text-zinc-500">
                            {group.transactions.length} {group.transactions.length === 1 ? "transação" : "transações"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {!singleCardWithdraw && group.status === "available" && canWithdrawFromGroup(group) && (
                          getWithdrawableCents(group) <= WITHDRAW_FEE_CENTS ? (
                            <span className="px-3 py-1 text-xs font-medium text-zinc-400 bg-zinc-100 rounded-full cursor-not-allowed" title="Valor insuficiente para cobrir a taxa de transferência">
                              Valor insuficiente
                            </span>
                          ) : (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleWithdrawClick(group);
                              }}
                              disabled={withdrawingGroup === group.dateKey}
                              className="px-3 py-1 text-xs font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 rounded-full transition-colors"
                            >
                              {withdrawingGroup === group.dateKey ? "Processando..." : "Solicitar Saque"}
                            </button>
                          )
                        )}
                        {partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status) === "aprovado" && (
                          <Badge variant="success" size="sm">
                            Aprovado{withdrawnGroups.get(group.dateLabel)?.paid_at
                              ? ` em ${new Date(withdrawnGroups.get(group.dateLabel)!.paid_at!).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" })}`
                              : ""}
                          </Badge>
                        )}
                        {partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status) === "pendente" && (
                          <span className="flex items-center gap-1 px-3 py-1 text-xs font-medium text-amber-700 bg-amber-50 rounded-full">
                            <Clock className="h-3 w-3" />
                            Pendente
                          </span>
                        )}
                        {!singleCardWithdraw && group.status === "available" && withdrawnGroups.get(group.dateLabel)?.status === "failed" && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleWithdrawClick(group);
                            }}
                            disabled={withdrawingGroup === group.dateKey}
                            className="px-3 py-1 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-full transition-colors"
                          >
                            Falhou - Tentar novamente
                          </button>
                        )}
                        {(() => {
                          const label = partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status);
                          if (label === "pendente" || label === "aprovado" || label === "falhou") return null;
                          return getStatusBadge(group.status);
                        })()}
                        <span className={cn(
                          "text-sm font-semibold",
                          partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status) === "aprovado"
                            ? "text-success-600"
                            : partnerWithdrawLabel(group.status, withdrawnGroups.get(group.dateLabel)?.status) === "pendente"
                            ? "text-amber-600"
                            : group.status === "paid" ? "text-success-600"
                            : group.status === "available" ? "text-warning-600"
                            : "text-zinc-700"
                        )}>
                          {formatCurrency(
                            (group.status === "available" && canWithdrawFromGroup(group)
                              ? getWithdrawableCents(group)
                              : group.totalCents) / 100
                          )}
                        </span>
                        {group.status === "available" &&
                          canWithdrawFromGroup(group) &&
                          getWithdrawableCents(group) < group.totalCents && (
                          <span className="text-[10px] text-amber-600 whitespace-nowrap">
                            de {formatCurrency(group.totalCents / 100)}
                          </span>
                        )}
                        {expandedGroup === group.dateKey ? (
                          <ChevronDown className="h-4 w-4 text-zinc-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-zinc-400" />
                        )}
                      </div>
                    </button>

                    {/* Expanded Transactions */}
                    {expandedGroup === group.dateKey && (
                      <div className="border-t border-zinc-200">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Cliente</TableHead>
                              <TableHead>Data</TableHead>
                              <TableHead className="text-right">Valor</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {group.transactions.map((tx) => {
                              const isNeg = tx.commission_amount_cents < 0;
                              return (
                                <TableRow key={tx.id}>
                                  <TableCell>
                                    <div className="flex items-center gap-2">
                                      <div className={cn(
                                        "h-7 w-7 rounded-full flex items-center justify-center text-xs font-bold",
                                        isNeg ? "bg-error-50 text-error-600" : "bg-primary-50 text-primary-600"
                                      )}>
                                        {(tx.customerName || "?")[0].toUpperCase()}
                                      </div>
                                      <div>
                                        <span className="text-sm text-zinc-700">
                                          {tx.customerName || "Cliente"}
                                        </span>
                                        {isNeg && (
                                          <p className="text-[10px] text-error-500 font-medium">Estorno</p>
                                        )}
                                      </div>
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-sm text-zinc-500">
                                    {tx.paid_at
                                      ? new Date(tx.paid_at).toLocaleDateString("pt-BR")
                                      : "-"}
                                  </TableCell>
                                  <TableCell className={cn(
                                    "text-right text-sm font-medium",
                                    isNeg ? "text-error-600" : "text-success-600"
                                  )}>
                                    {isNeg ? "-" : "+"}{formatCurrency(Math.abs(tx.commission_amount_cents) / 100)}
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* PIX Key Input Modal (first-time setup) */}
      {pixModalGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setPixModalGroup(null)}
          />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-6 animate-fade-in-up">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-zinc-900">Chave PIX para recebimento</h3>
              <button
                onClick={() => setPixModalGroup(null)}
                className="p-2 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-sm text-zinc-500 mb-5">
              Informe sua chave PIX para receber os saques. Esta chave será salva para os próximos saques.
            </p>

            <div className="mb-6">
              <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                Chave PIX
              </label>
              <input
                type="text"
                value={pixKey}
                onChange={(e) => setPixKey(e.target.value)}
                placeholder="CPF, email, telefone ou chave aleatória"
                className="w-full px-4 py-2.5 border border-zinc-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-purple-500/20 focus:border-purple-300 transition-all"
              />
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setPixModalGroup(null)}
                className="flex-1 px-4 py-2.5 text-sm font-medium text-zinc-700 bg-zinc-100 hover:bg-zinc-200 rounded-xl transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={handleSavePixKey}
                disabled={savingPix || !pixKey.trim()}
                className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 disabled:cursor-not-allowed rounded-xl transition-colors"
              >
                {savingPix ? "Salvando..." : "Salvar e Continuar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmGroup && (() => {
        const WITHDRAW_FEE_CENTS = 200;
        const grossCents = getWithdrawableCents(confirmGroup);
        const netCents = grossCents - WITHDRAW_FEE_CENTS;
        const periodoMaior = grossCents < confirmGroup.totalCents;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div
              className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              onClick={() => setConfirmGroup(null)}
            />
            <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-6 animate-fade-in-up">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-zinc-900">Confirmar Saque</h3>
                <button
                  onClick={() => setConfirmGroup(null)}
                  className="p-2 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <p className="text-sm text-zinc-500 mb-5">
                Confira os dados abaixo antes de confirmar o saque. A transferência será processada via PIX.
              </p>

              <div className="bg-zinc-50 rounded-xl p-4 space-y-3 mb-6">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-zinc-500">Comissão</span>
                  <span className="text-sm font-medium text-zinc-900">
                    {formatCurrency(grossCents / 100)}
                  </span>
                </div>
                {periodoMaior && (
                  <p className="text-xs text-amber-700">
                    Período liberado: {formatCurrency(confirmGroup.totalCents / 100)}.
                    Valor ajustado ao seu saldo disponível.
                  </p>
                )}
                <div className="h-px bg-zinc-200" />
                <div className="flex justify-between items-center">
                  <span className="text-sm text-zinc-500">Taxa de transferência</span>
                  <span className="text-sm font-medium text-red-500">
                    - {formatCurrency(WITHDRAW_FEE_CENTS / 100)}
                  </span>
                </div>
                <div className="h-px bg-zinc-200" />
                <div className="flex justify-between items-center">
                  <span className="text-sm text-zinc-500 font-semibold">Valor a receber</span>
                  <span className="text-lg font-bold text-zinc-900">
                    {formatCurrency(netCents / 100)}
                  </span>
                </div>
                <div className="h-px bg-zinc-200" />
                <div className="flex justify-between items-start">
                  <span className="text-sm text-zinc-500">Chave PIX</span>
                  <span className="text-sm font-medium text-zinc-900 text-right max-w-[200px] break-all">
                    {affiliate?.payout_pix_key}
                  </span>
                </div>
                <div className="h-px bg-zinc-200" />
                <div className="flex justify-between items-center">
                  <span className="text-sm text-zinc-500">Liberação</span>
                  <span className="text-sm font-medium text-zinc-700">
                    {singleCardWithdraw
                      ? coveredPaymentGroups
                          .filter((group) => group.status === "available")
                          .map((group) => group.dateLabel)
                          .join(" e ")
                      : confirmGroup.dateLabel}
                  </span>
                </div>
              </div>

              <p className="text-xs text-amber-600 bg-amber-50 rounded-lg p-3 mb-6">
                Ao confirmar, a transferência PIX de {formatCurrency(netCents / 100)} será criada automaticamente. Verifique se sua chave PIX está correta.
              </p>

              <div className="flex gap-3">
                <button
                  onClick={() => setConfirmGroup(null)}
                  className="flex-1 px-4 py-2.5 text-sm font-medium text-zinc-700 bg-zinc-100 hover:bg-zinc-200 rounded-xl transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleConfirmWithdraw}
                  className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-xl transition-colors"
                >
                  Confirmar Saque
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Result Feedback Modal */}
      {withdrawResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setWithdrawResult(null)}
          />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-6 animate-fade-in-up">
            {withdrawResult.success ? (
              <>
                <div className="flex flex-col items-center text-center mb-6">
                  <div className="h-14 w-14 rounded-full bg-blue-50 flex items-center justify-center mb-4">
                    <Clock className="h-7 w-7 text-blue-600" />
                  </div>
                  <h3 className="text-lg font-bold text-zinc-900 mb-1">Saque Solicitado!</h3>
                  <p className="text-sm text-zinc-500">
                    Seu pagamento será processado em até 1 dia útil.
                  </p>
                </div>

                {(withdrawResult.ownerName || withdrawResult.bankName) && (
                  <div className="bg-zinc-50 rounded-xl p-4 space-y-2 mb-6">
                    {withdrawResult.ownerName && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-zinc-500">Titular</span>
                        <span className="text-sm font-medium text-zinc-900">{withdrawResult.ownerName}</span>
                      </div>
                    )}
                    {withdrawResult.bankName && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-zinc-500">Banco</span>
                        <span className="text-sm font-medium text-zinc-700">{withdrawResult.bankName}</span>
                      </div>
                    )}
                  </div>
                )}

                <p className="text-xs text-zinc-400 text-center mb-4">
                  Você receberá um email quando o pagamento for confirmado.
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-col items-center text-center mb-6">
                  <div className="h-14 w-14 rounded-full bg-red-50 flex items-center justify-center mb-4">
                    <AlertCircle className="h-7 w-7 text-red-600" />
                  </div>
                  <h3 className="text-lg font-bold text-zinc-900 mb-1">Erro no Saque</h3>
                  <p className="text-sm text-zinc-500">
                    {withdrawResult.error}
                  </p>
                </div>
              </>
            )}

            <button
              onClick={() => setWithdrawResult(null)}
              className="w-full px-4 py-2.5 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-xl transition-colors"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
