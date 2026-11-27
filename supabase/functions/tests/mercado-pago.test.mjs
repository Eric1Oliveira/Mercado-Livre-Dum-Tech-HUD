// Testes do cliente do Mercado Pago (supabase/functions/mensalidade/mp.ts).
//
//     node --test supabase/functions/tests/mercado-pago.test.mjs
//
// Sem rede: o fetch entra como funcao de mentira.

import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

import {
  acaoDoAviso, assinaturaConfere, buscarAssinatura, buscarParcela, cancelarAssinatura, criarAssinatura,
  mensagemDaRecusa, mudarValor, quemSou,
} from "../mensalidade/mp.ts";

const SEGREDO = "segredo-do-webhook";

function assinar(dataId, pedido, ts = "1730700000") {
  const v1 = createHmac("sha256", SEGREDO).update(`id:${dataId};request-id:${pedido};ts:${ts};`).digest("hex");
  return `ts=${ts},v1=${v1}`;
}

function mpDeMentira(respostas) {
  const chamadas = [];
  return {
    chamadas,
    mp: {
      token: "TEST-123",
      buscar: async (url, init = {}) => {
        chamadas.push({ url, init, corpo: init.body ? JSON.parse(init.body) : null });
        const r = respostas.shift();
        if (r instanceof Error) throw r;
        return new Response(JSON.stringify(r.corpo ?? {}), { status: r.status ?? 200 });
      },
    },
  };
}

test("x-signature: certo, errado, id maiusculo e sem cabecalho", async () => {
  const cab = { assinatura: assinar("123abc", "req-1"), pedido: "req-1" };
  assert.equal(await assinaturaConfere(SEGREDO, cab, "123abc"), true);
  assert.equal(await assinaturaConfere(SEGREDO, cab, "123ABC"), true, "data.id maiusculo vira minusculo");
  assert.equal(await assinaturaConfere("outro", cab, "123abc"), false);
  assert.equal(await assinaturaConfere(SEGREDO, { ...cab, pedido: "req-2" }, "123abc"), false);
  assert.equal(await assinaturaConfere(SEGREDO, { assinatura: null, pedido: "req-1" }, "123abc"), false);
  assert.equal(await assinaturaConfere(SEGREDO, { assinatura: "ts=1", pedido: "req-1" }, "123abc"), false);
  assert.equal(await assinaturaConfere("", cab, "123abc"), false, "sem segredo nada confere");
});

test("criar assinatura: o corpo que o MP recebe", async () => {
  const { mp, chamadas } = mpDeMentira([{ status: 201, corpo: { id: "pre_abc123", status: "authorized" } }]);
  const r = await criarAssinatura(mp, {
    pedido: "11111111-1111-1111-1111-111111111111", email: "dono@loja.com.br", token: "card-tok",
    valor: 59.9, motivo: "DumTech Hub - Loja", inicio: "2026-11-11T12:00:00.000-03:00",
    volta: "https://dumtechsolution.com/",
  });
  assert.deepEqual(r, { ok: true, id: "pre_abc123", situacao: "authorized" });
  const { url, init, corpo } = chamadas[0];
  assert.equal(url, "https://api.mercadopago.com/preapproval");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer TEST-123");
  assert.ok(init.headers["X-Idempotency-Key"]);
  assert.equal(corpo.status, "authorized");
  assert.equal(corpo.card_token_id, "card-tok");
  assert.equal(corpo.payer_email, "dono@loja.com.br");
  assert.equal(corpo.external_reference, "11111111-1111-1111-1111-111111111111");
  assert.deepEqual(corpo.auto_recurring, {
    frequency: 1, frequency_type: "months", transaction_amount: 59.9, currency_id: "BRL",
    start_date: "2026-11-11T12:00:00.000-03:00",
  });
});

test("criar assinatura sem inicio comeca agora", async () => {
  const { mp, chamadas } = mpDeMentira([{ status: 201, corpo: { id: "pre_x12345", status: "authorized" } }]);
  await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal("start_date" in chamadas[0].corpo.auto_recurring, false);
});

test("cartao recusado vira frase amigavel; rede e 5xx sao temporarios", async () => {
  let { mp } = mpDeMentira([{ status: 400, corpo: { message: "Card token invalid", cause: [{ description: "invalid card token" }] } }]);
  let r = await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal(r.ok, false);
  assert.equal(r.temporario, false);
  assert.match(r.mensagem, /cartão/i);

  ({ mp } = mpDeMentira([{ status: 503, corpo: {} }]));
  r = await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal(r.ok, false);
  assert.equal(r.temporario, true);

  ({ mp } = mpDeMentira([new Error("rede caiu")]));
  r = await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal(r.temporario, true);

  ({ mp } = mpDeMentira([{ status: 201, corpo: { id: "pre_x12345", status: "pending" } }]));
  r = await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal(r.ok, false, "assinatura que nao saiu autorizada nao vale");
});

test("mensagens da recusa", () => {
  assert.match(mensagemDaRecusa("insufficient_amount"), /limite/);
  assert.match(mensagemDaRecusa("security code invalid"), /código de segurança/);
  assert.match(mensagemDaRecusa("card expired"), /venc/);
  assert.match(mensagemDaRecusa("qualquer coisa"), /não foi aceito/);
  // o dono da conta do MP testando com o proprio e-mail
  assert.match(mensagemDaRecusa("http_400: Payer and collector cannot be the same user"), /mesmo e-mail/);
  assert.match(mensagemDaRecusa("http_400: Cannot pay yourself"), /mesmo e-mail/);
  // cartao/usuario de teste numa conta real, ou o contrario
  assert.match(mensagemDaRecusa("http_400: Both payer and collector must be real or test users"), /teste/);
});

test("a recusa guarda o status e o codigo de cada causa (para achar o motivo no log)", async () => {
  const { mp } = mpDeMentira([{ status: 400, corpo: { message: "Invalid", cause: [{ code: "CC_VAL_433", description: "Credit card validation has failed" }] } }]);
  const r = await criarAssinatura(mp, { pedido: "p", email: "a@b.co", token: "t", valor: 10, motivo: "m", inicio: null, volta: "v" });
  assert.equal(r.recusa, "http_400: Invalid | CC_VAL_433 Credit card validation has failed");
});

test("buscar assinatura e parcela", async () => {
  const { mp, chamadas } = mpDeMentira([
    { corpo: { id: "pre_abc123", status: "cancelled", external_reference: "ped-1", next_payment_date: "2026-12-04T10:00:00.000-03:00" } },
    { corpo: { preapproval_id: "pre_abc123", status: "processed", payment: { id: 9, status: "approved" } } },
    { status: 404, corpo: {} },
  ]);
  assert.deepEqual(await buscarAssinatura(mp, "pre_abc123"),
    { id: "pre_abc123", situacao: "cancelled", pedido: "ped-1", proxima: "2026-12-04" });
  assert.deepEqual(await buscarParcela(mp, "777"), { assinatura: "pre_abc123", pagamento: "approved", situacao: "processed" });
  assert.equal(await buscarAssinatura(mp, "nada"), null);
  assert.equal(chamadas[1].url, "https://api.mercadopago.com/authorized_payments/777");
});

test("mudar valor e cancelar", async () => {
  const { mp, chamadas } = mpDeMentira([{ corpo: {} }, { corpo: {} }, { status: 400, corpo: {} }]);
  assert.equal(await mudarValor(mp, "pre_abc123", 69.9), true);
  assert.deepEqual(chamadas[0].corpo, { auto_recurring: { transaction_amount: 69.9, currency_id: "BRL" } });
  assert.equal(chamadas[0].init.method, "PUT");
  assert.equal(await cancelarAssinatura(mp, "pre_abc123"), true);
  assert.deepEqual(chamadas[1].corpo, { status: "cancelled" });
  assert.equal(await cancelarAssinatura(mp, "pre_abc123"), false);
});

test("quem sou: a conta do token, ou null", async () => {
  let { mp } = mpDeMentira([{ corpo: { id: 42, nickname: "DUMTECH" } }]);
  assert.deepEqual(await quemSou(mp), { id: "42", conta: "DUMTECH", teste: false });
  // conta de teste vendedor com credenciais de producao (APP_USR-): ainda e teste
  ({ mp } = mpDeMentira([{ corpo: { id: 7, nickname: "TESTUSER123", tags: ["normal", "test_user"] } }]));
  assert.deepEqual(await quemSou(mp), { id: "7", conta: "TESTUSER123", teste: true });
  ({ mp } = mpDeMentira([{ corpo: { id: 8, nickname: "LOJA", email: "test_user_1@testuser.com" } }]));
  assert.equal((await quemSou(mp)).teste, true);
  ({ mp } = mpDeMentira([{ status: 401, corpo: {} }]));
  assert.equal(await quemSou(mp), null);
  ({ mp } = mpDeMentira([new Error("rede")]));
  assert.equal(await quemSou(mp), null);
});

test("o que cada aviso do MP vira", () => {
  assert.deepEqual(acaoDoAviso("assinatura", { situacao: "authorized" }), { acao: "confirmar" });
  assert.deepEqual(acaoDoAviso("assinatura", { situacao: "cancelled", proxima: "2026-12-04" }), { acao: "cancelou", ate: "2026-12-04" });
  assert.deepEqual(acaoDoAviso("assinatura", { situacao: "paused" }), { acao: "falhou" });
  assert.deepEqual(acaoDoAviso("assinatura", { situacao: "pending" }), { acao: "nada" });
  assert.deepEqual(acaoDoAviso("parcela", { pagamento: "approved" }), { acao: "em_dia" });
  assert.deepEqual(acaoDoAviso("parcela", { pagamento: "rejected" }), { acao: "falhou" });
  assert.deepEqual(acaoDoAviso("parcela", { pagamento: "", situacao: "scheduled" }), { acao: "nada" });
});
