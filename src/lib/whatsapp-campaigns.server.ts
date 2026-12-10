import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { ConsultaError, consultarCpf, emBlackFriday, lojaAtiva, opcaoPrincipal, podeReativar, valorReativacao } from "./popmed-consulta.server";

type Valores = { n: number; total: number; pct: number; final: number; reativacao?: boolean };

type AdminClient = SupabaseClient<Database>;
type ClaimedRecipient = Database["public"]["Tables"]["whatsapp_campaign_recipients"]["Row"];


export async function createCampaign(admin: AdminClient, userId: string, input: {
  accountId: string;
  name: string;
  audienceMode: "selected" | "all_open";
  contactIds: string[];
  scheduledFor: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new Error("Informe o nome da campanha");
  if (input.audienceMode === "selected" && input.contactIds.length === 0) throw new Error("Selecione ao menos um devedor");

  const { data: isAdmin, error: roleError } = await admin.rpc("has_role", { _user_id: userId, _account_id: input.accountId, _role: "admin" });
  if (roleError || !isAdmin) throw new Error("Apenas administradores podem criar campanhas");

  const { data: channel } = await admin.from("channels").select("id, config, enabled").eq("account_id", input.accountId).eq("channel_type", "whatsapp").eq("enabled", true).maybeSingle();
  const config = asObject(channel?.config);
  if (!channel || config.evolution_instance_status !== "connected") throw new Error("Conecte o WhatsApp antes de criar a campanha");
  const { data: inbox } = await admin.from("inboxes").select("id").eq("channel_id", channel.id).maybeSingle();
  if (!inbox) throw new Error("Caixa do WhatsApp não encontrada");
  const { data: deployment } = await admin.from("agent_persona_deployments").select("persona_id").eq("account_id", input.accountId).eq("inbox_id", inbox.id).eq("enabled", true).eq("autonomy", "auto").maybeSingle();
  if (!deployment) throw new Error("Ative a Bia no WhatsApp antes de criar a campanha");

  let debtQuery = admin.from("debts").select("id, contact_id, valor_atual, vencimento, origem, descricao, contact:contacts!inner(id, name, phone_number, blocked)").eq("account_id", input.accountId).in("status", ["aberto", "em_negociacao"]);
  if (input.audienceMode === "selected") debtQuery = debtQuery.in("contact_id", input.contactIds);
  const { data: debts, error: debtsError } = await debtQuery.order("vencimento", { ascending: true }).limit(5000);
  if (debtsError) throw new Error(debtsError.message);

  const { data: dncRows } = await admin.from("dnc_list").select("phone_number, phone_e164").eq("account_id", input.accountId);
  const dnc = new Set((dncRows ?? []).flatMap((row) => [normalizePhone(row.phone_number), normalizePhone(row.phone_e164)]).filter(Boolean));
  type DebtRow = NonNullable<typeof debts>[number];
  const grouped = new Map<string, { contact: { id: string; name: string | null; phone_number: string | null; blocked: boolean }; debts: DebtRow[] }>();
  let skipped = 0;
  for (const debt of debts ?? []) {
    const contact = Array.isArray(debt.contact) ? debt.contact[0] : debt.contact;
    const phone = normalizePhone(contact?.phone_number ?? null);
    if (!contact || contact.blocked || phone.length < 10 || phone.length > 15 || dnc.has(phone)) { skipped += 1; continue; }
    const current: { contact: typeof contact; debts: DebtRow[] } = grouped.get(contact.id) ?? { contact, debts: [] };
    current.debts.push(debt);
    grouped.set(contact.id, current);
  }
  if (grouped.size === 0) throw new Error("Nenhum devedor elegível com dívida aberta e WhatsApp válido");

  const now = new Date();
  const scheduledDate = input.scheduledFor ? new Date(input.scheduledFor) : null;
  if (scheduledDate && Number.isNaN(scheduledDate.getTime())) throw new Error("Data de agendamento inválida");
  const startsAt = scheduledDate && scheduledDate > now ? scheduledDate : now;
  const status = scheduledDate && scheduledDate > now ? "scheduled" : "running";
  const { data: campaign, error: campaignError } = await admin.from("whatsapp_campaigns").insert({
    account_id: input.accountId,
    inbox_id: inbox.id,
    persona_id: deployment.persona_id,
    name,
    audience_mode: input.audienceMode,
    status,
    scheduled_for: scheduledDate?.toISOString() ?? null,
    daily_limit: 100,
    contact_count: grouped.size,
    skipped_count: skipped,
    created_by_id: userId,
    started_at: status === "running" ? now.toISOString() : null,
  }).select("id").single();
  if (campaignError || !campaign) throw new Error(campaignError?.message ?? "Não foi possível criar a campanha");

  const recipients = Array.from(grouped.values()).map(({ contact, debts: contactDebts }) => ({
    campaign_id: campaign.id,
    account_id: input.accountId,
    contact_id: contact.id,
    phone_number: normalizePhone(contact.phone_number),
    debt_ids: contactDebts.map((debt) => debt.id),
    debt_data: {
      debtor_name: contact.name ?? "cliente",
      total_open: contactDebts.reduce((sum, debt) => sum + Number(debt.valor_atual ?? 0), 0),
      nearest_due_date: contactDebts.map((debt) => debt.vencimento).sort()[0] ?? null,
      descriptions: contactDebts.map((debt) => debt.descricao || debt.origem).filter(Boolean).slice(0, 5),
      debt_count: contactDebts.length,
    } as NonNullable<Json>,
    dispatch_after: startsAt.toISOString(),
  }));
  const { error: recipientsError } = await admin.from("whatsapp_campaign_recipients").insert(recipients);
  if (recipientsError) {
    await admin.from("whatsapp_campaigns").update({ status: "failed", last_error: recipientsError.message, finished_at: new Date().toISOString() }).eq("id", campaign.id);
    throw new Error(recipientsError.message);
  }
  return { campaignId: campaign.id, queued: recipients.length, skipped, status };
}

export async function controlCampaign(admin: AdminClient, userId: string, campaignId: string, action: "pause" | "resume" | "cancel") {
  const { data: campaign } = await admin.from("whatsapp_campaigns").select("account_id").eq("id", campaignId).maybeSingle();
  if (!campaign) throw new Error("Campanha não encontrada");
  const { data: isAdmin } = await admin.rpc("has_role", { _user_id: userId, _account_id: campaign.account_id, _role: "admin" });
  if (!isAdmin) throw new Error("Apenas administradores podem controlar campanhas");
  const nextStatus = action === "pause" ? "paused" : action === "resume" ? "running" : "canceled";
  await admin.from("whatsapp_campaigns").update({ status: nextStatus, finished_at: action === "cancel" ? new Date().toISOString() : null, updated_at: new Date().toISOString() }).eq("id", campaignId);
  if (action === "cancel") {
    await admin.from("whatsapp_campaign_recipients").update({ status: "skipped", skip_reason: "campaign_canceled" }).eq("campaign_id", campaignId).eq("status", "queued");
    await admin.rpc("refresh_whatsapp_campaign_totals", { p_campaign_id: campaignId });
  }
  return { status: nextStatus };
}

export async function dispatchCampaignBatch(admin: AdminClient, lovableApiKey: string) {
  // Collection messages only go out Mon–Fri 9h–18h (same window as the
  // calls, _shared/voice/guard.ts); queued customers wait for the next window.
  if (!isWithinSendingHours()) return { claimed: 0, sent: 0, failed: 0, requeued: 0, outside_hours: true };
  const { data: claimed, error } = await admin.rpc("claim_whatsapp_campaign_recipients", { p_limit: 2 });
  if (error) throw new Error(error.message);
  let sent = 0;
  let failed = 0;
  let requeued = 0;
  for (const row of claimed ?? []) {
    try {
      await dispatchOne(admin, lovableApiKey, row);
      sent += 1;
    } catch (error) {
      const failure = normalizeFailure(error);
      if (failure.pauseCampaign) await admin.from("whatsapp_campaigns").update({ status: "paused", last_error: failure.message }).eq("id", row.campaign_id);
      if (failure.retry && row.attempts < 3) {
        const delayMinutes = Math.min(60, 5 * 2 ** Math.max(0, row.attempts - 1));
        await admin.from("whatsapp_campaign_recipients").update({ status: "queued", last_error: failure.message, dispatch_after: new Date(Date.now() + delayMinutes * 60_000).toISOString() }).eq("id", row.id);
        requeued += 1;
      } else {
        await admin.from("whatsapp_campaign_recipients").update({ status: "failed", last_error: failure.message }).eq("id", row.id);
        failed += 1;
      }
    } finally {
      await admin.rpc("refresh_whatsapp_campaign_totals", { p_campaign_id: row.campaign_id });
    }
  }
  return { claimed: claimed?.length ?? 0, sent, failed, requeued };
}

async function dispatchOne(admin: AdminClient, lovableApiKey: string, row: ClaimedRecipient) {
  const { data: campaign } = await admin.from("whatsapp_campaigns").select("account_id, inbox_id, persona_id, status").eq("id", row.campaign_id).maybeSingle();
  if (!campaign || campaign.status !== "running") throw new Error("Campanha não está em execução");
  const [{ data: persona }, { data: settings }, { data: inbox }, { data: contact }] = await Promise.all([
    admin.from("agent_personas").select("name, system_prompt, enabled, status, elevenlabs_knowledge_base_ids").eq("id", campaign.persona_id).maybeSingle(),
    admin.from("company_settings").select("company_name, default_discount_pct, default_max_installments").eq("account_id", campaign.account_id).maybeSingle(),
    admin.from("inboxes").select("channel_id, channel_type").eq("id", campaign.inbox_id).maybeSingle(),
    admin.from("contacts").select("id, blocked").eq("id", row.contact_id).maybeSingle(),
  ]);
  if (!persona?.enabled || persona.status !== "active") throw new Error("A agente da campanha não está ativa");
  if (!contact || contact.blocked) throw new Error("O contato está bloqueado");
  if (inbox?.channel_type !== "whatsapp" || !inbox.channel_id) throw new Error("Canal de WhatsApp inválido");
  const { data: channel } = await admin.from("channels").select("config, enabled").eq("id", inbox.channel_id).maybeSingle();
  const config = asObject(channel?.config);
  if (!channel?.enabled || config.evolution_instance_status !== "connected") throw new Error("WhatsApp desconectado");

  const debt = asObject(row.debt_data);
  // Store integration on: ask POPMED's system right before the message
  // (guide 4.2, 21/10) — never charge from the stale Carteira.
  let valores: Valores | undefined;
  if (lojaAtiva()) {
    const r = await checarAntesDeCobrar(admin, row.contact_id);
    if (r.pular) {
      await admin.from("whatsapp_campaign_recipients").update({ status: "skipped", skip_reason: r.pular }).eq("id", row.id);
      return;
    }
    valores = r.valores;
  }
  const message = firstMessage(settings?.company_name ?? null, debt, valores);
  await admin.from("whatsapp_campaign_recipients").update({ status: "sending", generated_message: message }).eq("id", row.id);
  await admin.from("contact_inboxes").upsert({ contact_id: row.contact_id, inbox_id: campaign.inbox_id, source_id: `evolution:whatsapp:${row.phone_number}` }, { onConflict: "contact_id,inbox_id", ignoreDuplicates: true });
  const { data: conversationId, error: conversationError } = await admin.rpc("get_or_create_open_conversation", { p_account_id: campaign.account_id, p_contact_id: row.contact_id, p_inbox_id: campaign.inbox_id });
  if (conversationError || !conversationId) throw new Error("Não foi possível abrir a conversa");
  const providerMessageId = await sendEvolutionText(config, row.phone_number, message).catch(async (error) => {
    // Session down ("Connection Closed"): mark the channel, alert the admins
    // and pause the campaign; the customer goes back to the queue.
    if (error instanceof ProviderError && isEvolutionConnectionFailure(error.message)) {
      await markWhatsAppSendFailure(admin, inbox.channel_id!, campaign.account_id, config, error.message);
      throw new WhatsAppDownError("WhatsApp desconectado: o servidor Evolution fechou a conexão. Reconecte em Canais e retome a campanha.");
    }
    throw error;
  });
  const now = new Date().toISOString();
  const { data: saved, error: messageError } = await admin.from("messages").insert({
    account_id: campaign.account_id,
    inbox_id: campaign.inbox_id,
    conversation_id: conversationId,
    content: message,
    message_type: 1,
    sender_type: "AgentBot",
    sender_id: campaign.persona_id,
    content_type: 0,
    private: false,
    source_id: providerMessageId,
    content_attributes: { kind: "whatsapp_collection_campaign", campaign_id: row.campaign_id, recipient_id: row.id },
  }).select("id").single();
  if (messageError || !saved) throw new Error("Mensagem enviada, mas o histórico não pôde ser registrado");
  await admin.from("conversations").update({ last_activity_at: now }).eq("id", conversationId);
  await admin.from("whatsapp_campaign_recipients").update({ status: "sent", conversation_id: conversationId, message_id: saved.id, provider_message_id: providerMessageId, sent_at: now }).eq("id", row.id);
}

/**
 * First campaign message — fixed text written by POPMED (15/10); the AI
 * version asked for the customer's full name and didn't say the amount.
 * Same payment rule as the calls (supabase/functions/_shared/payment-links.ts):
 * à vista by PIX or card, no installments; 3 or more overdue get 10% off.
 */
function firstMessage(
  companyName: string | null,
  debt: Record<string, unknown>,
  /** From the CPF lookup (LOJA_POPMED_ATIVA); otherwise the Carteira + POPMED rule. */
  valores?: Valores,
) {
  const brl = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
  const first = String(debt.debtor_name ?? "").trim().split(/\s+/)[0] ?? "";
  const name = first ? `, ${first.charAt(0).toUpperCase()}${first.slice(1).toLowerCase()}` : "";
  const company = companyName || "POPMED";
  if (valores?.reativacao) {
    // Canceled for non-payment: reactivation as a new sale (06/11).
    const oferta = emBlackFriday()
      ? `Estamos com uma condição especial de Black Friday: para voltar, o primeiro mês sai por ${brl(valores.final)} (o plano normal é R$ 49,90), só até 30 de novembro.`
      : `Para voltar, o plano fica ${brl(valores.final)} por mês.`;
    return [
      `${greeting()}${name}.`,
      `Sou a Bia, da ${company}, tudo bem?`,
      "Seu plano com Clínico Geral 24 horas foi cancelado por falta de pagamento.",
      "Você pode reativar e voltar a ter consultas ilimitadas, todos os dias, sem sair de casa.",
      `${oferta} Você prefere pagar com cartão de crédito ou PIX?`,
    ].join("\n");
  }
  const n = valores?.n ?? Math.max(1, Number(debt.debt_count ?? 1));
  const total = valores?.total ?? Number(debt.total_open ?? 0);
  const pct = valores?.pct ?? (n >= 3 ? 10 : 0);
  const final = valores?.final ?? Math.round(total * (100 - pct)) / 100;
  const owed = n === 1
    ? `Sua mensalidade está em atraso, consta valor em aberto de ${brl(total)}.`
    : `Você tem ${n} mensalidades em atraso, consta valor em aberto de ${brl(total)}.`;
  const discount = pct > 0
    ? ` Pagando à vista, você tem ${pct}% de desconto e fica ${brl(final)}.`
    : "";
  // One sentence per line, as written by POPMED (06/11).
  return [
    `${greeting()}${name}.`,
    `Sou a Bia, da ${company}, tudo bem?`,
    "Vim te lembrar que você conta com Clínico Geral 24 horas, todos os dias, com consultas ilimitadas e atendimento sem sair de casa.",
    `${owed}${discount} Você prefere pagar com cartão de crédito ou PIX?`,
  ].join("\n");
}

/**
 * Guide 4.2 (21/10): before each collection message, the CPF lookup decides.
 * Skip whoever is no longer overdue, or whose recent store order (15 days)
 * may already be paid; lookup errors pause/retry instead of charging blind.
 */
async function checarAntesDeCobrar(admin: AdminClient, contactId: string): Promise<{ pular?: string; valores?: Valores }> {
  const { data: perfil } = await admin.from("debtor_profiles").select("doc_number").eq("contact_id", contactId).limit(1).maybeSingle();
  const cpf = String(perfil?.doc_number ?? "").replace(/\D/g, "");
  if (cpf.length !== 11) return { pular: "consulta: CPF não cadastrado" };

  const { data: convs } = await admin.from("conversations").select("additional_attributes").eq("contact_id", contactId);
  const recente = (convs ?? []).some((c) => {
    const p = asObject(asObject(c.additional_attributes as Json).loja_pedido as Json);
    return typeof p.criado_em === "string" && Date.now() - new Date(p.criado_em).getTime() < 15 * 86_400_000;
  });
  if (recente) return { pular: "consulta: link da loja enviado nos últimos 15 dias" };

  let c;
  try {
    c = await consultarCpf(cpf);
  } catch (error) {
    const status = error instanceof ConsultaError ? error.status : 503;
    throw new ProviderError(status === 401 || status === 404 ? 403 : 503, error instanceof Error ? error.message : "Consulta indisponível");
  }
  if (podeReativar(c)) return { valores: { n: 0, total: valorReativacao(), pct: 0, final: valorReativacao(), reativacao: true } };
  if (c.situacao !== "inadimplente") return { pular: `consulta: ${c.situacao}` };
  const o = opcaoPrincipal(c);
  if (c.sem_opcao || !o) return { pular: `consulta: sem opção (${c.sem_opcao ?? "acima do limite"})` };
  return { valores: { n: o.quantidade, total: o.valor_sem_desconto, pct: o.desconto_percentual, final: o.valor } };
}

async function sendEvolutionText(config: Record<string, unknown>, number: string, text: string) {
  const url = String(config.evolution_url ?? "").replace(/\/+$/, "");
  const apiKey = String(config.evolution_api_key ?? "");
  const instance = String(config.evolution_instance_name ?? "");
  if (!url || !apiKey || !instance) throw new Error("Credenciais do WhatsApp incompletas");
  const response = await fetch(`${url}/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ number: normalizePhone(number), text }),
  });
  const raw = await response.text();
  if (!response.ok) throw new ProviderError(response.status, `Evolution ${response.status}: ${raw.slice(0, 240)}`);
  const parsed = raw ? JSON.parse(raw) as { key?: { id?: string }; messageId?: string; id?: string } : {};
  return parsed.key?.id ?? parsed.messageId ?? parsed.id ?? null;
}

function saoPauloNow() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date());
  return { weekday: parts.find((p) => p.type === "weekday")?.value ?? "", hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0) };
}

function isWithinSendingHours() {
  const { weekday, hour } = saoPauloNow();
  return !["Sat", "Sun"].includes(weekday) && hour >= 9 && hour < 18;
}

function greeting() {
  const { hour } = saoPauloNow();
  return hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
}

class ProviderError extends Error { constructor(public status: number, message: string) { super(message); } }
class WhatsAppDownError extends Error {}

// Same rule as supabase/functions/_shared/evolution/health.ts (edge functions).
function isEvolutionConnectionFailure(body: string) {
  return /Connection Closed|Connection Failure|not connected|instance does not exist/i.test(body);
}

async function markWhatsAppSendFailure(admin: AdminClient, channelId: string, accountId: string, config: Record<string, unknown>, message: string) {
  try {
    const previous = asObject(config.evolution_send_error as Json);
    const lastAlert = typeof previous.alerted_at === "string" ? new Date(previous.alerted_at).getTime() : 0;
    const now = new Date();
    const alert = now.getTime() - lastAlert > 6 * 3600 * 1000;
    const sendError = { at: now.toISOString(), message: message.slice(0, 300), alerted_at: alert ? now.toISOString() : previous.alerted_at ?? null };
    await admin.from("channels").update({ config: { ...config, evolution_send_error: sendError } as NonNullable<Json> }).eq("id", channelId);
    if (!alert) return;
    const { data: admins } = await admin.from("user_roles").select("user_id").eq("account_id", accountId).eq("role", "admin");
    if (!admins?.length) return;
    await admin.from("notifications").insert(admins.map((a) => ({
      account_id: accountId,
      user_id: a.user_id,
      kind: "whatsapp_send_failed",
      title: "WhatsApp sem enviar mensagens",
      body: "O envio pelo WhatsApp da Bia falhou (conexão fechada). Abra Canais e clique em Reconectar.",
      link_to: "/channels",
      metadata: { channel_id: channelId, error: message.slice(0, 300) },
    })));
  } catch (error) {
    console.warn("[whatsapp-campaign] could not record send failure", error);
  }
}
function normalizeFailure(error: unknown) {
  const message = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
  if (error instanceof WhatsAppDownError) return { message, retry: true, pauseCampaign: true };
  if (error instanceof ProviderError) return { message, retry: error.status === 429 || error.status >= 500, pauseCampaign: error.status === 401 || error.status === 403 };
  const blocked = /bloqueado|não está em execução/i.test(message);
  const disconnected = /desconectado|Credenciais|Canal de WhatsApp inválido/i.test(message);
  return { message, retry: !blocked && !disconnected, pauseCampaign: disconnected };
}
function normalizePhone(value: string | null) { return (value ?? "").replace(/\D/g, ""); }
function asObject(value: Json | null | undefined): Record<string, any> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {}; }