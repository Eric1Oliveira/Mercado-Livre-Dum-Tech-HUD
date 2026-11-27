// O Mercado Pago: a API de assinatura (preapproval, sem plano associado) e a
// conferencia dos avisos (webhook). Sem Deno: a rede entra por parametro.
// Testado em supabase/functions/tests/mercado-pago.test.mjs.
//
// API (https://www.mercadopago.com.br/developers/pt/reference)
//   POST /preapproval              cria a assinatura ja autorizada com o token do cartao
//   GET  /preapproval/{id}         status, external_reference, next_payment_date
//   PUT  /preapproval/{id}         muda o valor ou cancela
//   GET  /authorized_payments/{id} cada parcela: preapproval_id, payment.status
//
// Aviso (webhook): cabecalhos x-signature ("ts=...,v1=...") e x-request-id;
// o HMAC-SHA256 com o segredo do webhook vai sobre
//   id:<data.id em minusculas>;request-id:<x-request-id>;ts:<ts>;
// O corpo do aviso NUNCA e usado como verdade: o servidor busca o recurso aqui.

export const API_MP = "https://api.mercadopago.com";

export type Buscar = (url: string, init?: RequestInit) => Promise<Response>;
export type MP = { token: string; buscar: Buscar };

type Criada = { ok: true; id: string; situacao: string };
type Recusada = { ok: false; recusa: string; mensagem: string; temporario: boolean };

const ID = /^[A-Za-z0-9_-]{6,64}$/;
const TEMPORARIO = "Não conseguimos falar com o Mercado Pago agora. Tente de novo em instantes.";

// ============================================================== o aviso ==
export async function assinaturaConfere(
  segredo: string,
  cabecalhos: { assinatura: string | null; pedido: string | null },
  dataId: string,
): Promise<boolean> {
  if (!segredo || !cabecalhos.assinatura || !dataId) return false;
  const partes = Object.fromEntries(
    cabecalhos.assinatura.split(",").map((p) => p.split("=").map((s) => s.trim()) as [string, string]),
  );
  if (!partes.ts || !partes.v1) return false;
  const manifesto = `id:${dataId.toLowerCase()};request-id:${cabecalhos.pedido ?? ""};ts:${partes.ts};`;
  const chave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const assinado = new Uint8Array(await crypto.subtle.sign("HMAC", chave, new TextEncoder().encode(manifesto)));
  const esperado = [...assinado].map((b) => b.toString(16).padStart(2, "0")).join("");
  return iguais(esperado, partes.v1.toLowerCase());
}

/** Comparacao em tempo constante (nao vaza quantos caracteres bateram). */
export function iguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diferenca === 0;
}

/** O que cada aviso vira no banco. */
export function acaoDoAviso(
  tipo: "assinatura" | "parcela",
  r: { situacao?: string; proxima?: string | null; pagamento?: string },
): { acao: "confirmar" | "em_dia" | "falhou" | "cancelou" | "nada"; ate?: string | null } {
  if (tipo === "assinatura") {
    if (r.situacao === "authorized") return { acao: "confirmar" };
    if (r.situacao === "cancelled") return { acao: "cancelou", ate: r.proxima ?? null };
    if (r.situacao === "paused") return { acao: "falhou" };
    return { acao: "nada" };
  }
  if (r.pagamento === "approved") return { acao: "em_dia" };
  if (r.pagamento === "rejected") return { acao: "falhou" };
  return { acao: "nada" };
}

// ================================================================ a API ==
async function chamar(mp: MP, metodo: string, caminho: string, corpo?: unknown, chave?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${mp.token}`, "Content-Type": "application/json" };
  if (chave) headers["X-Idempotency-Key"] = chave;
  const resposta = await mp.buscar(`${API_MP}${caminho}`, {
    method: metodo,
    headers,
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(15_000),
  });
  const dados = await resposta.json().catch(() => ({}));
  return { status: resposta.status, dados: dados ?? {} };
}

export async function criarAssinatura(mp: MP, a: {
  pedido: string; email: string; token: string; valor: number; motivo: string; inicio: string | null; volta: string;
}): Promise<Criada | Recusada> {
  const recorrencia: Record<string, unknown> = {
    frequency: 1, frequency_type: "months", transaction_amount: a.valor, currency_id: "BRL",
  };
  if (a.inicio) recorrencia.start_date = a.inicio;
  let r;
  try {
    r = await chamar(mp, "POST", "/preapproval", {
      reason: a.motivo.slice(0, 120),
      external_reference: a.pedido,
      payer_email: a.email,
      card_token_id: a.token,
      auto_recurring: recorrencia,
      back_url: a.volta,
      status: "authorized",
    }, `${a.pedido}:${a.token.slice(-24)}`);
  } catch {
    return { ok: false, recusa: "rede", mensagem: TEMPORARIO, temporario: true };
  }
  if (r.status >= 500 || r.status === 429) {
    return { ok: false, recusa: `http_${r.status}`, mensagem: TEMPORARIO, temporario: true };
  }
  if (r.status >= 200 && r.status < 300 && ID.test(String(r.dados.id ?? "")) && r.dados.status === "authorized") {
    return { ok: true, id: String(r.dados.id), situacao: String(r.dados.status) };
  }
  // o motivo inteiro (status + codigo de cada causa): e por ele que se acha o problema no log
  const causas = Array.isArray(r.dados.cause)
    ? r.dados.cause.map((c: any) => [c?.code, c?.description].filter(Boolean).join(" ")) : [];
  const texto = [r.dados.message, ...causas].filter(Boolean).join(" | ") || String(r.dados.status ?? "sem motivo");
  const causa = `http_${r.status}: ${texto}`.slice(0, 300);
  return { ok: false, recusa: causa, mensagem: mensagemDaRecusa(causa), temporario: false };
}

export async function buscarAssinatura(mp: MP, id: string) {
  if (!ID.test(id)) return null;
  const r = await chamar(mp, "GET", `/preapproval/${id}`);
  if (r.status !== 200 || !r.dados.id) return null;
  return {
    id: String(r.dados.id),
    situacao: String(r.dados.status ?? ""),
    pedido: String(r.dados.external_reference ?? ""),
    proxima: /^\d{4}-\d{2}-\d{2}/.test(String(r.dados.next_payment_date ?? ""))
      ? String(r.dados.next_payment_date).slice(0, 10) : null,
  };
}

export async function buscarParcela(mp: MP, id: string) {
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(id)) return null;
  const r = await chamar(mp, "GET", `/authorized_payments/${id}`);
  if (r.status !== 200 || !r.dados.preapproval_id) return null;
  return {
    assinatura: String(r.dados.preapproval_id),
    pagamento: String(r.dados.payment?.status ?? ""),
    situacao: String(r.dados.status ?? ""),
  };
}

export async function mudarValor(mp: MP, id: string, valor: number): Promise<boolean> {
  if (!ID.test(id)) return false;
  const r = await chamar(mp, "PUT", `/preapproval/${id}`, { auto_recurring: { transaction_amount: valor, currency_id: "BRL" } });
  return r.status === 200;
}

/**
 * A conta dona do token (o painel mostra "conectado a ..."). null = token nao vale.
 * teste = conta de teste do MP (o teste de assinatura usa as credenciais de
 * PRODUCAO de uma conta de teste vendedor, entao o prefixo TEST- nao basta).
 */
export async function quemSou(mp: MP): Promise<{ id: string; conta: string; teste: boolean } | null> {
  try {
    const r = await chamar(mp, "GET", "/users/me");
    if (r.status !== 200 || !r.dados.id) return null;
    const conta = String(r.dados.nickname || r.dados.email || r.dados.id);
    const tags = Array.isArray(r.dados.tags) ? r.dados.tags.map(String) : [];
    const teste = tags.includes("test_user") || /^TEST/i.test(conta) || /@testuser\.com$/i.test(String(r.dados.email ?? ""));
    return { id: String(r.dados.id), conta, teste };
  } catch {
    return null;
  }
}

export async function cancelarAssinatura(mp: MP, id: string): Promise<boolean> {
  if (!ID.test(id)) return false;
  const r = await chamar(mp, "PUT", `/preapproval/${id}`, { status: "cancelled" });
  return r.status === 200;
}

/** O motivo do MP em frase para quem esta pagando. */
export function mensagemDaRecusa(causa: string): string {
  const t = String(causa ?? "").toLowerCase();
  if (/same user|yourself|mesmo usu/.test(t)) {
    return "Este é o mesmo e-mail da conta que recebe os pagamentos. Para assinar, use outro e-mail.";
  }
  if (/real or test|test user|usuarios? de teste|usuários? de teste/.test(t)) {
    return "Cartão ou e-mail de teste não funcionam aqui (nem o contrário). Use os dois do mesmo tipo.";
  }
  if (/insufficient|saldo|limit/.test(t)) {
    return "O cartão não tem limite disponível para este valor. Tente outro cartão, por favor.";
  }
  if (/security|cvv|cvc/.test(t)) return "Confira o código de segurança do cartão (os 3 números atrás) e tente de novo.";
  if (/expir|venc/.test(t) && !/token/.test(t)) return "Este cartão parece vencido. Confira a validade ou use outro cartão.";
  if (/token/.test(t)) return "Os dados do cartão não foram aceitos. Digite de novo, por favor, ou use outro cartão.";
  return "O cartão não foi aceito. Confira os dados ou tente outro cartão.";
}
