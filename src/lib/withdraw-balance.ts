import type { SupabaseClient } from "@supabase/supabase-js";

export interface WithdrawBalance {
  liquidoLiberadoCents: number;
  sacadoCents: number;
  saldoDisponivelCents: number;
  ajustePendenteCents: number;
  compensacaoCents: number;
  /** Saques já pagos. Não inclui o que ainda está em processamento. */
  recebidoCents: number;
}

const PAGE = 1000;

export function parseBrlToCents(t: string | null): number {
  if (!t) return 0;
  const cleaned = t.replace(/[^0-9,]/g, "").replace(",", ".");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

// Calcula o saldo real do afiliado a partir das transactions já liberadas
// (commission líquida com taxa do gateway aplicada via migration 012) menos os
// withdraw_requests pagos/em processamento.
//
// IMPORTANTE: o `amount_text` dos withdraw_requests anteriores a ~12/03/2026
// foi gravado em valor BRUTO (antes do recálculo de 0.93 da migration 012).
// Pra esses saques antigos, `sacadoCents` fica ~7% maior que o valor que de
// fato foi pago — o que reduz `saldoDisponivelCents`. Isso é INTENCIONAL: o
// afiliado recebeu a mais na época e a diferença é compensada automaticamente
// nos saques futuros. `ajustePendenteCents` expõe o quanto está sendo
// compensado pra que a UI possa explicar isso ao parceiro.
export async function getWithdrawBalance(
  supabaseAdmin: SupabaseClient,
  affiliateId: string
): Promise<WithdrawBalance> {
  let txOffset = 0;
  let liquidoLiberadoCents = 0;
  const bucketLiquidoByDateLabel = new Map<string, number>();
  while (true) {
    const { data: txPage, error: txErr } = await supabaseAdmin
      .from("transactions")
      .select("id, commission_amount_cents, available_at")
      .eq("affiliate_id", affiliateId)
      .not("available_at", "is", null)
      .lte("available_at", new Date().toISOString())
      .order("available_at", { ascending: true })
      .order("id", { ascending: true })
      .range(txOffset, txOffset + PAGE - 1);
    if (txErr) break;
    const rows = (txPage || []) as Array<{
      commission_amount_cents: number | null;
      available_at: string | null;
    }>;
    for (const r of rows) {
      const cents = r.commission_amount_cents || 0;
      liquidoLiberadoCents += cents;
      if (r.available_at) {
        const label = new Date(r.available_at).toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          timeZone: "America/Sao_Paulo",
        });
        bucketLiquidoByDateLabel.set(
          label,
          (bucketLiquidoByDateLabel.get(label) || 0) + cents
        );
      }
    }
    if (rows.length < PAGE) break;
    txOffset += PAGE;
  }

  const [{ data: prevWithdraws }, { data: adjustmentsRows }] = await Promise.all([
    supabaseAdmin
      .from("withdraw_requests")
      .select("amount_text, status, date_label")
      .eq("affiliate_id", affiliateId)
      .in("status", ["paid", "processing"]),
    supabaseAdmin
      .from("withdraw_balance_adjustments")
      .select("amount_cents")
      .eq("affiliate_id", affiliateId),
  ]);

  const compensacaoCents = (adjustmentsRows || []).reduce(
    (sum, a: { amount_cents: number | null }) => sum + (a.amount_cents || 0),
    0
  );
  liquidoLiberadoCents += compensacaoCents;

  let sacadoCents = 0;
  let recebidoCents = 0;
  let ajustePendenteCents = 0;
  (prevWithdraws || []).forEach(
    (w: {
      amount_text: string | null;
      status: string;
      date_label: string | null;
    }) => {
      const sacadoBruto = parseBrlToCents(w.amount_text);
      sacadoCents += sacadoBruto;
      if (w.status === "paid") recebidoCents += sacadoBruto;
      // Se o bucket atual de transactions desse `date_label` é menor que o
      // sacado, a diferença é o "ajuste histórico" (migration 012 reduziu as
      // transactions em 7%, mas o amount_text foi salvo em bruto).
      if (w.date_label) {
        const bucketLiquido = bucketLiquidoByDateLabel.get(w.date_label) ?? 0;
        const diff = sacadoBruto - bucketLiquido;
        if (diff > 0) ajustePendenteCents += diff;
      }
    }
  );

  // ajustePendenteCents = quanto ainda falta compensar via
  // withdraw_balance_adjustments. Em afiliados já compensados pelo script
  // 024, esse valor cai pra 0 (compensacaoCents cobre o legado).
  const ajustePendenteRestante = Math.max(ajustePendenteCents - compensacaoCents, 0);

  return {
    liquidoLiberadoCents,
    sacadoCents,
    saldoDisponivelCents: liquidoLiberadoCents - sacadoCents,
    ajustePendenteCents: ajustePendenteRestante,
    compensacaoCents,
    recebidoCents,
  };
}

/**
 * Saldo que o painel deve mostrar.
 * Um saque leva o saldo real e fica carimbado na data do botão. Essa data
 * pode ser menor que o valor sacado, porque inclui períodos anteriores que
 * não tinham saque próprio. Descontar só o grupo da data deixa esse pedaço
 * aparecendo de novo como disponível.
 */
export function panelCashCents(
  releasedCents: number,
  withdraws: Array<{ status: string; amount_text: string | null }>,
  adjustmentsCents = 0
): { availableCents: number; receivedCents: number } {
  let reserved = 0;
  let received = 0;
  for (const withdraw of withdraws) {
    const cents = parseBrlToCents(withdraw.amount_text);
    if (withdraw.status === "paid") {
      reserved += cents;
      received += cents;
    } else if (withdraw.status === "processing") {
      reserved += cents;
    }
  }
  return {
    availableCents: releasedCents + adjustmentsCents - reserved,
    receivedCents: received,
  };
}

/**
 * Marca como pago os períodos já cobertos por saques anteriores.
 * O saldo real (líquido − PIX) explica só os buckets mais novos;
 * o resto "Disponível" é fantasma — o valor já saiu num saque de
 * outro date_label.
 */
export function applyWithdrawCoverage<T extends {
  dateKey: string;
  totalCents: number;
  status: "paid" | "available" | "pending";
}>(groups: T[], saldoDisponivelCents: number | null | undefined): T[] {
  if (saldoDisponivelCents == null || !Number.isFinite(saldoDisponivelCents)) {
    return groups;
  }
  const need = Math.max(saldoDisponivelCents, 0);
  const availableNewestFirst = groups
    .filter((g) => g.status === "available")
    .slice()
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  const keepAvailable = new Set<string>();
  let left = need;
  for (const g of availableNewestFirst) {
    if (left <= 0) break;
    keepAvailable.add(g.dateKey);
    left -= g.totalCents;
  }
  return groups.map((g) => {
    if (g.status !== "available") return g;
    if (keepAvailable.has(g.dateKey)) return g;
    return { ...g, status: "paid" as const };
  });
}

export type PartnerWithdrawLabel =
  | "pendente"
  | "aprovado"
  | "pago"
  | "disponivel"
  | "aguardando_liberacao"
  | "falhou";

/**
 * O saque criado no Asaas fica PENDING até o Alex autorizar no app.
 * Nesse intervalo o saldo já foi reservado e a cobertura marca o período
 * como pago — a tela não pode acompanhar isso. Pendente enquanto o Asaas
 * não confirmar; aprovado só depois do webhook TRANSFER_DONE.
 */
export function partnerWithdrawLabel(
  groupStatus: "paid" | "available" | "pending",
  withdrawStatus: string | null | undefined
): PartnerWithdrawLabel {
  if (withdrawStatus === "processing" || withdrawStatus === "pending") return "pendente";
  if (withdrawStatus === "failed" || withdrawStatus === "rejected") return "falhou";
  if (withdrawStatus === "paid") return "aprovado";
  if (groupStatus === "paid") return "pago";
  if (groupStatus === "available") return "disponivel";
  return "aguardando_liberacao";
}

export function formatBrl(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}
