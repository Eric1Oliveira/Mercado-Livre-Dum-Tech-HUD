// Testes do nucleo da Edge Function `mensalidade` (Node >= 23.6 roda .ts direto).
//
//     node --test supabase/functions/tests/mensalidade.test.mjs
//
// Sem rede e sem banco: o rpc e o e-mail entram como funcoes de mentira.

import test from "node:test";
import assert from "node:assert/strict";

import { admin, assinar, aviso, cadastro, cancelar, cartas, rotaDe, rotina } from "../mensalidade/nucleo.ts";
import { hashSegredo } from "../checkout/nucleo.ts";
import { createHmac } from "node:crypto";

const NOVA = {
  ok: true, caso: "nova", nome: "Padaria Pão de Ouro", email: "dono@padaria.com.br",
  chave: "7K4M-9QX2-BT5H-3DWZ", tipo: "teste", ate: "2026-11-10", dias_teste: 7,
  assinar: false, adicionais: [], valor: null, link: "",
};

function ambiente(respostaDoBanco, { email = true } = {}) {
  const chamadas = [];
  const enviados = [];
  return {
    chamadas, enviados,
    site: "https://dumtechsolution.com",
    whatsapp: "5511978042160",
    rpc: async (funcao, parametros) => { chamadas.push({ funcao, parametros }); return respostaDoBanco; },
    enviarEmail: email ? async (carta) => { enviados.push(carta); return true; } : undefined,
  };
}

const CORPO = { nome: "  Padaria Pão de Ouro ", email: "Dono@Padaria.com.br", whatsapp: "(11) 90000-0001",
                adicionais: ["ORDENS", "agenda"], assinar: false };

test("as rotas", () => {
  assert.equal(rotaDe("/functions/v1/mensalidade/cadastro"), "cadastro");
  assert.equal(rotaDe("/mensalidade/admin"), "admin");
  assert.equal(rotaDe("/mensalidade/qualquer"), "");
});

test("cadastro confere o que chega antes de ir ao banco", async () => {
  for (const [corpo, erro] of [
    [{ ...CORPO, nome: "  " }, "nome"],
    [{ ...CORPO, email: "nao-e-email" }, "email_invalido"],
    [{ ...CORPO, whatsapp: "123" }, "whatsapp"],
  ]) {
    const amb = ambiente(NOVA);
    const r = await cadastro(amb, corpo, "10.0.0.1");
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.corpo.erro, erro);
    assert.equal(amb.chamadas.length, 0, "foi ao banco com dado torto");
  }
});

test("cadastro novo: o banco recebe tudo limpo e a chave vai so por e-mail", async () => {
  const amb = ambiente(NOVA);
  const r = await cadastro(amb, CORPO, "10.0.0.1");
  assert.equal(r.status, 200);
  assert.deepEqual(amb.chamadas[0], {
    funcao: "dumtech_cadastrar_mensal",
    parametros: { p_nome: "Padaria Pão de Ouro", p_email: "dono@padaria.com.br", p_telefone: "11900000001",
                  p_adicionais: ["ORDENS", "AGENDA"], p_assinar: false, p_ip: "10.0.0.1",
                  p_plano: null, p_cupom: "" },
  });
  assert.ok(!JSON.stringify(r.corpo).includes(NOVA.chave), "a chave apareceu no navegador");
  assert.equal(amb.enviados.length, 1);
  assert.equal(amb.enviados[0].para, "dono@padaria.com.br");
  assert.ok(amb.enviados[0].texto.includes(NOVA.chave), "o e-mail nao leva a chave");
  assert.ok(amb.enviados[0].texto.includes("https://dumtechsolution.com/baixar/"), "sem o link para baixar");
  assert.ok(amb.enviados[0].texto.includes("10/11/2026"), "sem a data do fim do teste");
});

test("o navegador recebe a MESMA resposta para e-mail novo, repetido e vitalicio", async () => {
  const comAssinar = { ...NOVA, assinar: true, adicionais: ["AGENDA"], valor: 119.8, link: "https://loja.infinitepay.io/x" };
  const respostas = [];
  for (const caso of ["nova", "ja_tem", "vitalicio"]) {
    const amb = ambiente({ ...comAssinar, caso, chave: caso === "vitalicio" ? null : NOVA.chave });
    const r = await cadastro(amb, { ...CORPO, assinar: true }, "10.0.0.1");
    respostas.push(JSON.stringify(r));
  }
  assert.equal(new Set(respostas).size, 1, `respostas diferentes: ${respostas.join(" | ")}`);
  assert.equal(JSON.parse(respostas[0]).corpo.link, "https://loja.infinitepay.io/x");
});

test("com o cartao ligado, todo mundo recebe pedido e segredo (o vitalicio, um que nao abre nada)", async () => {
  const comCartao = { ...NOVA, assinar: true, automatica: true, adicionais: ["AGENDA"], valor: 69.8, link: "" };
  const respostas = {};
  for (const caso of ["nova", "ja_tem", "vitalicio", "ja_assina"]) {
    const pedido = { nova: "22222222-2222-2222-2222-222222222222", ja_tem: "44444444-4444-4444-4444-444444444444" }[caso] ?? null;
    const amb = ambiente({ ...comCartao, caso, pedido, chave: caso === "vitalicio" ? null : NOVA.chave });
    const r = await cadastro(amb, { ...CORPO, assinar: true }, "10.0.0.1");
    assert.equal(r.status, 200, JSON.stringify(r));
    respostas[caso] = r.corpo;
    const guardou = amb.chamadas.find((c) => c.funcao === "dumtech_mp_segredo");
    if (pedido) {
      assert.equal(r.corpo.pedido, pedido);
      assert.match(guardou.parametros.p_hash, /^[0-9a-f]{64}$/, "o banco guarda so o hash");
      assert.ok(!JSON.stringify(guardou).includes(r.corpo.segredo), "o segredo foi ao banco");
    } else {
      assert.equal(guardou, undefined, "guardou segredo sem pedido");
      assert.match(r.corpo.pedido, /^[0-9a-f-]{36}$/);
    }
    assert.match(r.corpo.segredo, /^[A-Za-z0-9_-]{40,64}$/);
  }
  const formato = (c) => JSON.stringify(Object.keys(c).sort()) + c.valor + c.assinar;
  assert.equal(new Set(Object.values(respostas).map(formato)).size, 1, "as respostas mudam de formato por caso");
  assert.equal(new Set(Object.values(respostas).map((c) => c.pedido)).size, 4);
});

test("quem ja assina recebe o e-mail de que ja assina, sem cobranca dupla", async () => {
  const amb = ambiente({ ...NOVA, caso: "ja_assina", assinar: true, automatica: true, pedido: null, valor: 59.9 });
  await cadastro(amb, { ...CORPO, assinar: true }, "10.0.0.1");
  assert.match(amb.enviados[0].assunto, /já tem uma assinatura/);
  assert.match(amb.enviados[0].texto, /não cobrar duas vezes/);
});

test("cada caso recebe o e-mail certo", async () => {
  const deCada = {};
  for (const caso of ["nova", "ja_tem", "vitalicio"]) {
    const amb = ambiente({ ...NOVA, caso, chave: caso === "vitalicio" ? null : NOVA.chave });
    await cadastro(amb, CORPO, "10.0.0.1");
    deCada[caso] = amb.enviados[0];
  }
  assert.match(deCada.nova.assunto, /teste grátis/i);
  assert.ok(deCada.ja_tem.texto.includes(NOVA.chave), "reenvio sem a chave");
  assert.match(deCada.vitalicio.texto, /para sempre/);
  assert.match(deCada.vitalicio.texto, /não precisa assinar/);
  assert.ok(!/R\$/.test(deCada.vitalicio.texto), "vitalicio recebeu preco de mensalidade");
});

test("quem pediu para assinar recebe o plano, o valor e o link no e-mail", async () => {
  const amb = ambiente({ ...NOVA, assinar: true, adicionais: ["AGENDA", "ORDENS"], valor: 149.7,
                         link: "https://loja.infinitepay.io/dumtech/base-2" });
  await cadastro(amb, { ...CORPO, assinar: true }, "10.0.0.1");
  const texto = amb.enviados[0].texto;
  assert.ok(texto.includes("R$ 149,70"), texto);
  assert.ok(texto.includes("Agenda e Ordem de Serviço"), texto);
  assert.ok(texto.includes("https://loja.infinitepay.io/dumtech/base-2"), texto);

  // sem link para aquela quantidade: a gente chama no WhatsApp
  const semLink = ambiente({ ...NOVA, assinar: true, adicionais: [], valor: 89.9, link: "" });
  await cadastro(semLink, { ...CORPO, assinar: true }, "10.0.0.1");
  assert.match(semLink.enviados[0].texto, /WhatsApp/);
});

test("recusas do banco e falhas de e-mail viram texto de gente", async () => {
  let r = await cadastro(ambiente({ ok: false, erro: "muitas_tentativas", mensagem: "Espere um pouco." }), CORPO, "1.1.1.1");
  assert.equal(r.status, 429);
  assert.equal(r.corpo.mensagem, "Espere um pouco.");

  r = await cadastro(ambiente(null), CORPO, "1.1.1.1");
  assert.equal(r.status, 502);

  r = await cadastro(ambiente(NOVA, { email: false }), CORPO, "1.1.1.1");
  assert.equal(r.status, 501);

  const amb = ambiente(NOVA);
  amb.enviarEmail = async () => false;
  r = await cadastro(amb, CORPO, "1.1.1.1");
  assert.equal(r.status, 502);
  assert.match(r.corpo.mensagem, /e-mail/);
});

// --------------------------------------------------------------- painel --
const UUID = "0b9c6a4e-5f1d-4c3b-9a8e-7d6c5b4a3f2e";

function rpcDoEric(dados, status = 200) {
  const chamadas = [];
  const rpc = async (funcao, parametros) => { chamadas.push({ funcao, parametros }); return { status, dados }; };
  rpc.chamadas = chamadas;
  return rpc;
}

test("admin sem sessao e acao estranha sao recusados antes do banco", async () => {
  let r = await admin(ambiente(null), { acao: "confirmar", pedido: UUID }, null);
  assert.equal(r.status, 401);

  const rpc = rpcDoEric({ ok: true });
  r = await admin(ambiente(null), { acao: "apagar_tudo", pedido: UUID }, rpc);
  assert.equal(r.status, 400);
  r = await admin(ambiente(null), { acao: "confirmar", pedido: "nao-e-uuid" }, rpc);
  assert.equal(r.status, 400);
  assert.equal(rpc.chamadas.length, 0);
});

test("admin chama o banco com o token de quem chamou e manda o e-mail da acao", async () => {
  const casos = [
    ["confirmar", { pedido: UUID }, "dumtech_confirmar_assinatura", { p_pedido: UUID }, /confirmada/i],
    ["falhou", { licenca: UUID }, "dumtech_cobranca", { p_licenca: UUID, p_acao: "falhou", p_ate: null }, /confirmar a sua mensalidade/i],
    ["em_dia", { licenca: UUID }, "dumtech_cobranca", { p_licenca: UUID, p_acao: "em_dia", p_ate: null }, /em dia/i],
    ["cancelou", { licenca: UUID, ate: "2026-12-01" }, "dumtech_cobranca",
     { p_licenca: UUID, p_acao: "cancelou", p_ate: "2026-12-01" }, /encerrada/i],
    ["estender", { licenca: UUID, dias: 3 }, "dumtech_estender_teste_mensal", { p_licenca: UUID, p_dias: 3 }, /mais dias/i],
  ];
  for (const [acao, extra, funcao, parametros, assunto] of casos) {
    const amb = ambiente(null);
    const rpc = rpcDoEric({ ok: true, nome: "Padaria", email: "dono@padaria.com.br", chave: NOVA.chave,
                            ate: "2026-11-10", adicionais: ["AGENDA"], valor: 119.8, mudanca: false });
    const r = await admin(amb, { acao, ...extra }, rpc);
    assert.equal(r.status, 200, `${acao}: ${JSON.stringify(r)}`);
    assert.deepEqual(rpc.chamadas.find((c) => c.funcao === funcao), { funcao, parametros }, acao);
    assert.equal(amb.enviados.length, 1, `${acao} sem e-mail`);
    assert.match(amb.enviados[0].assunto, assunto, acao);
    assert.equal(r.corpo.email_enviado, true);
  }
});

test("descartar nao manda e-mail; sem ser admin vira 403", async () => {
  const amb = ambiente(null);
  let r = await admin(amb, { acao: "descartar", pedido: UUID }, rpcDoEric({ ok: true }));
  assert.equal(r.status, 200);
  assert.equal(amb.enviados.length, 0);

  r = await admin(ambiente(null), { acao: "falhou", licenca: UUID },
                  rpcDoEric({ code: "42501", message: "Apenas a DumTech faz isso." }, 403));
  assert.equal(r.status, 403);

  r = await admin(ambiente(null), { acao: "falhou", licenca: UUID },
                  rpcDoEric({ ok: false, erro: "tipo", mensagem: "Só dá para marcar cobrança em licença de mensalidade." }));
  assert.equal(r.status, 400);
  assert.match(r.corpo.mensagem, /mensalidade/);
});

// ---------------------------------------------------------------- textos --
test("todo e-mail e amigavel: sem termo tecnico e com o contato da DumTech", () => {
  const dados = { nome: "Ana Maria", email: "a@b.com", chave: NOVA.chave, ate: "2026-11-10", dias_teste: 7,
                  assinar: true, adicionais: ["CLIENTES"], valor: 119.8, link: "https://loja.infinitepay.io/x",
                  mudanca: false };
  const amb = ambiente(null);
  const PROIBIDO = /licenca_id|token|rpc|erro interno|undefined|\[object/i;
  const QUEBRADO = /\bnull\b|\bNaN\b/; // "Financeiro" tem "nan": aqui a caixa importa
  for (const [nome, montar] of Object.entries(cartas)) {
    const carta = montar(dados, amb);
    assert.ok(carta.assunto && carta.texto && carta.html, nome);
    assert.ok(!PROIBIDO.test(carta.texto) && !QUEBRADO.test(carta.texto), `${nome} tem termo tecnico: ${carta.texto}`);
    assert.ok(carta.texto.startsWith("Olá, Ana!"), `${nome} nao cumprimenta pelo nome`);
    assert.ok(carta.texto.includes("(11) 97804-2160"), `${nome} sem o WhatsApp`);
  }
});

test("o HTML escapa o que vem de fora", () => {
  const carta = cartas.boasVindas({ ...NOVA, nome: "<script>alert(1)</script>" }, ambiente(null));
  assert.ok(!carta.html.includes("<script>alert"), "nome entrou sem escapar");
});


// ------------------------------------------------- planos, cupom e a ficha --
test("cadastro leva o plano pronto e o cupom, e recusa o que vem torto antes do banco", async () => {
  const amb = ambiente(NOVA);
  await cadastro(amb, { ...CORPO, assinar: true, plano: UUID, cupom: " parceiro10 " }, "10.0.0.1");
  assert.equal(amb.chamadas[0].parametros.p_plano, UUID);
  assert.equal(amb.chamadas[0].parametros.p_cupom, "PARCEIRO10");

  for (const [extra, erro] of [[{ plano: "nao-e-uuid" }, "plano"], [{ cupom: "<script>" }, "cupom"]]) {
    const torto = ambiente(NOVA);
    const r = await cadastro(torto, { ...CORPO, assinar: true, ...extra }, "10.0.0.1");
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.corpo.erro, erro);
    assert.equal(torto.chamadas.length, 0);
  }
});

test("o e-mail fala do plano pronto pelo nome e pelos modulos", async () => {
  const amb = ambiente({ ...NOVA, assinar: true, plano: "Salão", modulos: ["AGENDA", "CLIENTES", "FINANCEIRO"],
                         valor: 119.9, link: "https://loja.infinitepay.io/x" });
  await cadastro(amb, { ...CORPO, assinar: true, plano: UUID }, "10.0.0.1");
  assert.match(amb.enviados[0].texto, /plano Salão \(Agenda, Clientes e Financeiro\)/);
});

test("a ficha: ajustar, ativar e reabrir chamam o banco certo", async () => {
  const casos = [
    ["ajustar", { licenca: UUID, modulos: ["VENDAS", "AGENDA"], valor: 99.9, computadores: 2, ate: "2026-12-01", observacoes: "ok" },
     "dumtech_ajustar_assinatura",
     { p_licenca: UUID, p_plano: null, p_modulos: ["VENDAS", "AGENDA"], p_valor: 99.9, p_computadores: 2,
       p_ate: "2026-12-01", p_observacoes: "ok" }],
    ["ativar", { licenca: UUID, plano: UUID }, "dumtech_ativar_assinatura",
     { p_licenca: UUID, p_plano: UUID, p_modulos: null, p_valor: null }],
    ["reabrir", { licenca: UUID }, "dumtech_reabrir_assinatura", { p_licenca: UUID }],
  ];
  for (const [acao, extra, funcao, parametros] of casos) {
    const rpc = rpcDoEric({ ok: true, nome: "Padaria", email: "dono@padaria.com.br", valor: 99.9,
                            mudou: { valor: { de: 89.9, para: 99.9 } }, modulos: ["VENDAS"] });
    const r = await admin(ambiente(null), { acao, ...extra }, rpc);
    assert.equal(r.status, 200, `${acao}: ${JSON.stringify(r)}`);
    assert.deepEqual(rpc.chamadas.find((c) => c.funcao === funcao), { funcao, parametros }, acao);
  }
});

test("avisar = false nao manda e-mail; ajuste so interno (anotacoes) tambem nao", async () => {
  let amb = ambiente(null);
  await admin(amb, { acao: "falhou", licenca: UUID, avisar: false },
              rpcDoEric({ ok: true, nome: "P", email: "p@x.com", ate: "2026-11-10" }));
  assert.equal(amb.enviados.length, 0);

  amb = ambiente(null);
  const r = await admin(amb, { acao: "ajustar", licenca: UUID, observacoes: "cliente antigo" },
                        rpcDoEric({ ok: true, nome: "P", email: "p@x.com", mudou: { anotacoes: true } }));
  assert.equal(amb.enviados.length, 0);
  assert.equal(r.corpo.email_enviado, false);

  amb = ambiente(null);
  await admin(amb, { acao: "ajustar", licenca: UUID, valor: 99.9 },
              rpcDoEric({ ok: true, nome: "P", email: "p@x.com", valor: 99.9, mudou: { valor: { de: 89.9, para: 99.9 } } }));
  assert.equal(amb.enviados.length, 1);
  assert.match(amb.enviados[0].texto, /R\$ 99,90/);
});

test("a ficha recusa dado torto antes do banco", async () => {
  for (const extra of [{ valor: -1 }, { valor: "muito" }, { computadores: 0 }, { ate: "amanha" },
                       { modulos: "VENDAS" }, { plano: "x" }]) {
    const rpc = rpcDoEric({ ok: true });
    const r = await admin(ambiente(null), { acao: "ajustar", licenca: UUID, ...extra }, rpc);
    assert.equal(r.status, 400, `${JSON.stringify(extra)}: ${JSON.stringify(r)}`);
    assert.equal(rpc.chamadas.length, 0);
  }
});

// ================================================== o Mercado Pago (cartao) ==
const SEGREDO_WH = "segredo-do-webhook";
const SEGREDO_ROTINA = "rotina-secreta-1234567890";
const PEDIDO = "33333333-3333-3333-3333-333333333333";
const SEGREDO_PEDIDO = "a".repeat(43);

function ambienteMP({ banco = {}, mp = [], comMP = true } = {}) {
  const chamadas = [];
  const enviados = [];
  const mpChamadas = [];
  return {
    chamadas, enviados, mpChamadas,
    site: "https://dumtechsolution.com",
    whatsapp: "5511978042160",
    hoje: () => "2026-11-04",
    segredoWebhook: SEGREDO_WH,
    segredoRotina: SEGREDO_ROTINA,
    rpc: async (funcao, parametros) => {
      chamadas.push({ funcao, parametros });
      const r = banco[funcao];
      return typeof r === "function" ? r(parametros) : (r ?? null);
    },
    enviarEmail: async (carta) => { enviados.push(carta); return true; },
    mp: comMP ? {
      token: "TEST-1",
      buscar: async (url, init = {}) => {
        mpChamadas.push({ url, metodo: init.method, corpo: init.body ? JSON.parse(init.body) : null });
        const r = mp.shift() ?? { status: 500 };
        return new Response(JSON.stringify(r.corpo ?? {}), { status: r.status ?? 200 });
      },
    } : undefined,
  };
}

const PEDIDO_ABERTO = { ok: true, pedido: PEDIDO, licenca: UUID, valor: 59.9, plano: "Loja",
                        modulos: ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES"], email: "dono@loja.com.br",
                        nome: "Loja da Ana", tipo: "teste", expira_em: "2026-11-10" };
const CONFIRMADO = { ok: true, mudou: true, nome: "Loja da Ana", email: "dono@loja.com.br", chave: NOVA.chave,
                     plano: "Loja", modulos: PEDIDO_ABERTO.modulos, valor: 59.9 };

test("as rotas do cartao", () => {
  assert.equal(rotaDe("/functions/v1/mensalidade/assinar"), "assinar");
  assert.equal(rotaDe("/functions/v1/mensalidade/mp"), "mp");
  assert.equal(rotaDe("/functions/v1/mensalidade/rotina/"), "rotina");
});

test("assinar: sem o MP configurado, oferece o WhatsApp sem ir ao banco", async () => {
  const amb = ambienteMP({ comMP: false });
  const r = await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal(r.status, 503);
  assert.equal(r.corpo.erro, "indisponivel");
  assert.match(r.corpo.mensagem, /WhatsApp/);
  assert.equal(amb.chamadas.length, 0);
});

test("assinar: pedido, segredo ou cartao tortos param antes do banco", async () => {
  for (const corpo of [
    { pedido: "x", segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" },
    { pedido: PEDIDO, segredo: "curto", token: "tok_cartao_123" },
    { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "<script>" },
  ]) {
    const amb = ambienteMP();
    const r = await assinar(amb, corpo);
    assert.equal(r.status, 400, JSON.stringify(corpo));
    assert.equal(amb.chamadas.length, 0);
    assert.equal(amb.mpChamadas.length, 0);
  }
});

test("assinar: cartao aceito confirma na hora, cobra so quando o teste acabaria e manda o e-mail", async () => {
  const amb = ambienteMP({
    banco: { dumtech_mp_pedido: PEDIDO_ABERTO, dumtech_mp_processando: { ok: true }, dumtech_mp_confirmar: CONFIRMADO },
    mp: [{ status: 201, corpo: { id: "pre_abc123", status: "authorized" } }],
  });
  const r = await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.corpo.ok, true);
  assert.deepEqual(amb.chamadas.map((c) => c.funcao),
    ["dumtech_mp_pedido", "dumtech_mp_processando", "dumtech_mp_confirmar"]);
  assert.match(amb.chamadas[0].parametros.p_hash, /^[0-9a-f]{64}$/);
  assert.equal(amb.chamadas[1].parametros.p_ligar, true);
  // o preco vem do pedido gravado; a 1a cobranca, no dia seguinte ao fim do teste
  assert.equal(amb.mpChamadas[0].corpo.auto_recurring.transaction_amount, 59.9);
  assert.equal(amb.mpChamadas[0].corpo.auto_recurring.start_date, "2026-11-11T12:00:00.000-03:00");
  assert.equal(amb.mpChamadas[0].corpo.payer_email, "dono@loja.com.br");
  assert.deepEqual(amb.chamadas[2].parametros,
    { p_pedido: PEDIDO, p_mp: "pre_abc123", p_situacao: "authorized", p_inicio: "2026-11-11" });
  assert.equal(amb.enviados.length, 1);
  assert.match(amb.enviados[0].texto, /Mercado Pago/);
  assert.match(amb.enviados[0].texto, /11\/11\/2026/);
});

test("assinar: quem ja e assinante (sem teste) comeca a pagar agora", async () => {
  const amb = ambienteMP({
    banco: { dumtech_mp_pedido: { ...PEDIDO_ABERTO, tipo: "assinatura", expira_em: null },
             dumtech_mp_processando: { ok: true }, dumtech_mp_confirmar: CONFIRMADO },
    mp: [{ status: 201, corpo: { id: "pre_abc123", status: "authorized" } }],
  });
  await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal("start_date" in amb.mpChamadas[0].corpo.auto_recurring, false);
  assert.equal(amb.chamadas[2].parametros.p_inicio, null);
});

test("assinar: cartao recusado devolve o pedido e explica sem termo tecnico", async () => {
  const amb = ambienteMP({
    banco: { dumtech_mp_pedido: PEDIDO_ABERTO, dumtech_mp_processando: { ok: true } },
    mp: [{ status: 400, corpo: { message: "insufficient_amount" } }],
  });
  const r = await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal(r.status, 402);
  assert.equal(r.corpo.erro, "cartao");
  assert.match(r.corpo.mensagem, /limite/);
  assert.equal(r.corpo.detalhe, "http_400: insufficient_amount", "o motivo do MP vai junto para o dono achar");
  const devolveu = amb.chamadas.find((c) => c.funcao === "dumtech_mp_processando" && c.parametros.p_ligar === false);
  assert.ok(devolveu, "o pedido ficou travado");
  assert.equal(amb.enviados.length, 0);
});

test("assinar: dois cliques nao viram duas assinaturas", async () => {
  const amb = ambienteMP({ banco: { dumtech_mp_pedido: PEDIDO_ABERTO, dumtech_mp_processando: { ok: false } } });
  const r = await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal(r.status, 409);
  assert.equal(amb.mpChamadas.length, 0);
});

test("assinar: segredo errado ou pedido vencido vem do banco com frase pronta", async () => {
  const amb = ambienteMP({ banco: { dumtech_mp_pedido: { ok: false, erro: "pedido", mensagem: "Este pedido não vale mais." } } });
  const r = await assinar(amb, { pedido: PEDIDO, segredo: SEGREDO_PEDIDO, token: "tok_cartao_123" });
  assert.equal(r.status, 400);
  assert.equal(r.corpo.mensagem, "Este pedido não vale mais.");
  assert.equal(amb.mpChamadas.length, 0);
});

function avisoAssinado(dataId, pedido = "req-1") {
  const ts = "1730700000";
  const v1 = createHmac("sha256", SEGREDO_WH).update(`id:${dataId};request-id:${pedido};ts:${ts};`).digest("hex");
  return { assinatura: `ts=${ts},v1=${v1}`, pedido };
}

test("aviso do MP: assinatura errada e recusada sem tocar em nada", async () => {
  const amb = ambienteMP();
  const consulta = new URLSearchParams({ type: "subscription_authorized_payment", "data.id": "777" });
  const r = await aviso(amb, consulta, { assinatura: "ts=1,v1=abc", pedido: "req-1" }, {});
  assert.equal(r.status, 401);
  assert.equal(amb.mpChamadas.length, 0);
  assert.equal(amb.chamadas.length, 0);
});

test("aviso do MP: parcela paga busca no MP, marca em dia e avisa so quando mudou", async () => {
  const banco = { dumtech_mp_aplicar: { ok: true, mudou: true, acao: "em_dia", nome: "Ana", email: "ana@loja.com.br" } };
  const amb = ambienteMP({ banco, mp: [{ corpo: { preapproval_id: "pre_abc123", status: "processed", payment: { status: "approved" } } }] });
  const consulta = new URLSearchParams({ type: "subscription_authorized_payment", "data.id": "777" });
  const r = await aviso(amb, consulta, avisoAssinado("777"), { type: "subscription_authorized_payment", data: { id: "nao-confio" } });
  assert.equal(r.status, 200);
  assert.equal(amb.mpChamadas[0].url, "https://api.mercadopago.com/authorized_payments/777");
  assert.deepEqual(amb.chamadas.find((c) => c.funcao === "dumtech_mp_aplicar").parametros,
    { p_mp: "pre_abc123", p_acao: "em_dia", p_ate: null, p_situacao: null });
  assert.equal(amb.enviados.length, 1);
  assert.match(amb.enviados[0].assunto, /em dia/);
  assert.ok(amb.chamadas.some((c) => c.funcao === "dumtech_mp_aviso"), "aviso nao registrado");

  const quieto = ambienteMP({ banco: { dumtech_mp_aplicar: { ok: true, mudou: false } },
                              mp: [{ corpo: { preapproval_id: "pre_abc123", payment: { status: "approved" } } }] });
  await aviso(quieto, consulta, avisoAssinado("777"), {});
  assert.equal(quieto.enviados.length, 0, "mandou e-mail sem mudanca");
});

test("aviso do MP: assinatura autorizada confirma o pedido pela referencia", async () => {
  const amb = ambienteMP({
    banco: { dumtech_mp_confirmar: CONFIRMADO },
    mp: [{ corpo: { id: "pre_abc123", status: "authorized", external_reference: PEDIDO } }],
  });
  const consulta = new URLSearchParams({ type: "subscription_preapproval", "data.id": "pre_abc123" });
  const r = await aviso(amb, consulta, avisoAssinado("pre_abc123"), {});
  assert.equal(r.status, 200);
  assert.deepEqual(amb.chamadas.find((c) => c.funcao === "dumtech_mp_confirmar").parametros,
    { p_pedido: PEDIDO, p_mp: "pre_abc123", p_situacao: "authorized", p_inicio: null });
  assert.equal(amb.enviados.length, 1);
});

test("aviso do MP: cancelada vira encerramento ate o fim do periodo pago", async () => {
  const amb = ambienteMP({
    banco: { dumtech_mp_aplicar: { ok: true, mudou: true, nome: "Ana", email: "ana@loja.com.br", ate: "2026-12-04" } },
    mp: [{ corpo: { id: "pre_abc123", status: "cancelled", next_payment_date: "2026-12-04T10:00:00.000-03:00" } }],
  });
  const consulta = new URLSearchParams({ type: "subscription_preapproval", "data.id": "pre_abc123" });
  await aviso(amb, consulta, avisoAssinado("pre_abc123"), {});
  assert.deepEqual(amb.chamadas.find((c) => c.funcao === "dumtech_mp_aplicar").parametros,
    { p_mp: "pre_abc123", p_acao: "cancelou", p_ate: "2026-12-04", p_situacao: "cancelled" });
  assert.match(amb.enviados[0].assunto, /encerrada/);
});

test("aviso do MP: MP fora do ar devolve 500 para ele mandar de novo", async () => {
  const amb = ambienteMP({ mp: [{ status: 503 }] });
  const consulta = new URLSearchParams({ type: "subscription_preapproval", "data.id": "pre_abc123" });
  const r = await aviso(amb, consulta, avisoAssinado("pre_abc123"), {});
  assert.equal(r.status, 500);
});

test("aviso do MP: outros tipos sao ignorados com 200", async () => {
  const amb = ambienteMP();
  const consulta = new URLSearchParams({ type: "payment", "data.id": "123" });
  const r = await aviso(amb, consulta, avisoAssinado("123"), {});
  assert.equal(r.status, 200);
  assert.equal(amb.mpChamadas.length, 0);
});

test("rotina: so com o segredo; confere, lembra e limpa", async () => {
  let amb = ambienteMP();
  let r = await rotina(amb, "errado");
  assert.equal(r.status, 401);
  assert.equal(amb.chamadas.length, 0);

  amb = ambienteMP({
    banco: {
      dumtech_mp_assinaturas: [{ licenca: UUID, mp: "pre_abc123" }, { licenca: UUID, mp: "pre_def456" }],
      dumtech_mp_aplicar: { ok: true, mudou: true, nome: "Ana", email: "ana@loja.com.br", ate: "2026-11-11" },
      dumtech_mp_lembretes: [{ licenca: UUID, tipo: "teste_2d", nome: "Bia", email: "bia@loja.com.br", ate: "2026-11-06" }],
      dumtech_mp_limpar_pedidos: 3,
    },
    mp: [{ corpo: { id: "pre_abc123", status: "authorized" } }, { corpo: { id: "pre_def456", status: "paused" } }],
  });
  r = await rotina(amb, SEGREDO_ROTINA);
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true, conferidas: 2, lembretes: 1, descartados: 3 });
  const aplicadas = amb.chamadas.filter((c) => c.funcao === "dumtech_mp_aplicar");
  assert.equal(aplicadas.length, 1, "aplicou na assinatura em dia");
  assert.equal(aplicadas[0].parametros.p_acao, "falhou");
  assert.ok(amb.enviados.some((e) => /2 dias/.test(e.assunto)), "sem o lembrete do teste");
});

test("painel: cancelar quem paga no cartao cancela no MP antes do banco", async () => {
  const comMP = { ok: true, tipo: "assinatura", mp_assinatura: "pre_abc123", mp_situacao: "authorized", valor: 59.9,
                  nome: "Ana", email: "ana@loja.com.br", ate: "2026-11-20" };
  let amb = ambienteMP({ mp: [{ corpo: {} }] });
  let rpc = rpcDoEric(comMP);
  let r = await admin(amb, { acao: "cancelou", licenca: UUID }, rpc);
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual(amb.mpChamadas[0], { url: "https://api.mercadopago.com/preapproval/pre_abc123", metodo: "PUT",
                                         corpo: { status: "cancelled" } });
  assert.ok(rpc.chamadas.some((c) => c.funcao === "dumtech_cobranca"));

  // o MP nao confirmou: nada muda no banco
  amb = ambienteMP({ mp: [{ status: 500 }] });
  rpc = rpcDoEric(comMP);
  r = await admin(amb, { acao: "cancelou", licenca: UUID }, rpc);
  assert.equal(r.status, 502);
  assert.ok(!rpc.chamadas.some((c) => c.funcao === "dumtech_cobranca"), "mexeu no banco sem o MP");

  // valor novo vai ao MP; o mesmo valor nao
  amb = ambienteMP({ mp: [{ corpo: {} }] });
  await admin(amb, { acao: "ajustar", licenca: UUID, valor: 69.9 }, rpcDoEric(comMP));
  assert.deepEqual(amb.mpChamadas[0].corpo, { auto_recurring: { transaction_amount: 69.9, currency_id: "BRL" } });
  amb = ambienteMP();
  await admin(amb, { acao: "ajustar", licenca: UUID, valor: 59.9 }, rpcDoEric(comMP));
  assert.equal(amb.mpChamadas.length, 0);
});

test("painel: status do Mercado Pago so para o admin", async () => {
  let r = await admin(ambienteMP(), { acao: "mp_status" }, rpcDoEric({ code: "42501" }, 403));
  assert.equal(r.status, 403);
  r = await admin(ambienteMP({ mp: [{ corpo: { id: 1, nickname: "DUMTECH" } }] }), { acao: "mp_status" }, rpcDoEric({ ok: false }));
  assert.deepEqual(r.corpo, { ok: true, configurado: true, conta: "DUMTECH", teste: true, webhook: true, rotina: true });
  r = await admin(ambienteMP({ comMP: false }), { acao: "mp_status" }, rpcDoEric({ ok: false }));
  assert.equal(r.corpo.configurado, false);
});

// ------------------------------------------- o cliente cancela pelo site --
const CODIGO_CANCELAR = "c".repeat(43);
const PARA_CANCELAR = {
  ok: true, licenca: UUID, nome: "Loja da Ana", email: "dono@loja.com.br", tipo: "assinatura", plano: "Loja",
  modulos: ["VENDAS", "ESTOQUE"], valor: 59.9, mp_assinatura: "2c938084abc", mp_situacao: "authorized",
  ja_cancelada: false, ate_padrao: "2026-11-11",
};

test("cancelar: a rota", () => {
  assert.equal(rotaDe("/functions/v1/mensalidade/cancelar"), "cancelar");
});

test("cancelar/pedir: e-mail torto para antes do banco; o de verdade manda o link so ao dono", async () => {
  const torto = ambienteMP();
  assert.equal((await cancelar(torto, { etapa: "pedir", email: "sem-arroba" })).status, 400);
  assert.equal(torto.chamadas.length, 0);

  const amb = ambienteMP({ banco: { dumtech_cancelar_pedir: { ok: true, enviar: true, nome: "Ana Maria", email: "dono@loja.com.br" } } });
  const r = await cancelar(amb, { etapa: "pedir", email: "  Dono@Loja.com.br " });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true });
  assert.equal(amb.chamadas[0].parametros.p_email, "dono@loja.com.br");
  assert.equal(amb.enviados.length, 1);
  const link = /assinatura\/\?c=([A-Za-z0-9_-]{40,64})/.exec(amb.enviados[0].texto);
  assert.ok(link, "o e-mail nao leva o link: " + amb.enviados[0].texto);
  assert.equal(amb.chamadas[0].parametros.p_hash, await hashSegredo(link[1]), "o banco guarda so o hash do codigo");
  assert.match(amb.enviados[0].assunto, /cancelamento/);
});

test("cancelar/pedir: e-mail sem assinatura recebe a MESMA resposta e nenhum e-mail sai", async () => {
  const amb = ambienteMP({ banco: { dumtech_cancelar_pedir: { ok: true, enviar: false } } });
  const r = await cancelar(amb, { etapa: "pedir", email: "ninguem@x.com" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true });
  assert.equal(amb.enviados.length, 0);

  const muitas = ambienteMP({ banco: { dumtech_cancelar_pedir: { ok: false, erro: "muitas_tentativas", mensagem: "Já mandamos o link." } } });
  const r2 = await cancelar(muitas, { etapa: "pedir", email: "a@b.com" });
  assert.equal(r2.status, 429);
});

test("cancelar/ver: mostra plano, valor e ate quando funciona (a proxima cobranca do MP)", async () => {
  const amb = ambienteMP({
    banco: { dumtech_cancelar_ver: PARA_CANCELAR },
    mp: [{ corpo: { id: "2c938084abc", status: "authorized", next_payment_date: "2026-12-04T10:00:00.000-03:00" } }],
  });
  const r = await cancelar(amb, { etapa: "ver", codigo: CODIGO_CANCELAR });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.corpo.ate, "2026-12-04");
  assert.equal(r.corpo.valor, 59.9);
  assert.match(r.corpo.plano, /Loja/);
  assert.equal(r.corpo.cartao, true);
  assert.equal(amb.chamadas[0].parametros.p_hash, await hashSegredo(CODIGO_CANCELAR));
  assert.ok(!JSON.stringify(r.corpo).includes("2c938084abc"), "o id do MP nao vai para o navegador");
  assert.ok(!JSON.stringify(r.corpo).includes(UUID), "o id da licenca nao vai para o navegador");
  assert.equal(amb.mpChamadas.length, 1);
  assert.equal(amb.mpChamadas[0].metodo, "GET", "ver nao cancela nada");
});

test("cancelar/ver: link torto, vencido ou ja usado viram frase de gente", async () => {
  const torto = ambienteMP();
  assert.equal((await cancelar(torto, { etapa: "ver", codigo: "curto" })).status, 400);
  assert.equal(torto.chamadas.length, 0);

  const vencido = ambienteMP({ banco: { dumtech_cancelar_ver: { ok: false, erro: "vencido", mensagem: "Este link venceu." } } });
  const r = await cancelar(vencido, { etapa: "ver", codigo: CODIGO_CANCELAR });
  assert.equal(r.status, 400);
  assert.equal(r.corpo.erro, "vencido");

  const ja = ambienteMP({ banco: { dumtech_cancelar_ver: { ...PARA_CANCELAR, ja_cancelada: true } } });
  assert.equal((await cancelar(ja, { etapa: "ver", codigo: CODIGO_CANCELAR })).corpo.erro, "ja_cancelada");
});

test("cancelar/confirmar: cancela no MP ANTES do banco, guarda o motivo e manda o e-mail", async () => {
  const amb = ambienteMP({
    banco: {
      dumtech_cancelar_ver: PARA_CANCELAR,
      dumtech_cancelar_concluir: { ok: true, nome: "Ana Maria", email: "dono@loja.com.br", ate: "2026-12-04" },
    },
    mp: [
      { corpo: { id: "2c938084abc", status: "authorized", next_payment_date: "2026-12-04T10:00:00.000-03:00" } },
      { corpo: { id: "2c938084abc", status: "cancelled" } },
    ],
  });
  const r = await cancelar(amb, { etapa: "confirmar", codigo: CODIGO_CANCELAR, motivo: "  Ficou caro para mim agora " });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.corpo.ate, "2026-12-04");
  assert.deepEqual(amb.mpChamadas.map((c) => c.metodo), ["GET", "PUT"]);
  assert.deepEqual(amb.mpChamadas[1].corpo, { status: "cancelled" });
  const concluir = amb.chamadas.find((c) => c.funcao === "dumtech_cancelar_concluir");
  assert.deepEqual(concluir.parametros, { p_hash: await hashSegredo(CODIGO_CANCELAR), p_motivo: "Ficou caro para mim agora", p_ate: "2026-12-04" });
  assert.equal(amb.enviados.length, 1);
  assert.match(amb.enviados[0].assunto, /encerrada/);
  assert.match(amb.enviados[0].texto, /04\/12\/2026/);
});

test("cancelar/confirmar: o MP nao confirmou -> nada muda no banco", async () => {
  const amb = ambienteMP({
    banco: { dumtech_cancelar_ver: PARA_CANCELAR, dumtech_cancelar_concluir: { ok: true } },
    mp: [{ corpo: { id: "2c938084abc", status: "authorized", next_payment_date: "2026-12-04" } }, { status: 500 }],
  });
  const r = await cancelar(amb, { etapa: "confirmar", codigo: CODIGO_CANCELAR });
  assert.equal(r.status, 502);
  assert.ok(!amb.chamadas.some((c) => c.funcao === "dumtech_cancelar_concluir"), "marcou cancelado sem o MP cancelar");
  assert.equal(amb.enviados.length, 0);
});

test("cancelar/confirmar: teste gratis sem cartao encerra no fim do teste, sem falar com o MP", async () => {
  const amb = ambienteMP({
    banco: {
      dumtech_cancelar_ver: { ...PARA_CANCELAR, tipo: "teste", mp_assinatura: null, mp_situacao: null, ate_padrao: "2026-11-10" },
      dumtech_cancelar_concluir: { ok: true, nome: "Ana", email: "dono@loja.com.br", ate: "2026-11-10" },
    },
  });
  const r = await cancelar(amb, { etapa: "confirmar", codigo: CODIGO_CANCELAR });
  assert.equal(r.status, 200);
  assert.equal(amb.mpChamadas.length, 0);
  assert.equal(amb.chamadas.find((c) => c.funcao === "dumtech_cancelar_concluir").parametros.p_ate, "2026-11-10");
});
