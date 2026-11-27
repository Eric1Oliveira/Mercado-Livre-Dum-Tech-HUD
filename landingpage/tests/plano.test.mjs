// Testes do motor do plano mensal. Rodar da pasta landingpage:
//
//     node --test tests/
//
// Modulo puro: sem navegador e sem internet.

import test from "node:test";
import assert from "node:assert/strict";

import {
  CONFIG_PADRAO, aplicarCupom, chaveCombinacao, codigoDeCupom, comConfig, configDoServidor, criarPlano, descontoDe,
  escolherPronto, modulosDaVitrine, partesDoPreco, perfil, planoAtual, planoPadrao, planoQueCobre, precoInicial,
  problemaNoCadastro, resumo, tirarCupom,
} from "../js/plano.js";

const SALAO = "0b9c6a4e-5f1d-4c3b-9a8e-7d6c5b4a3f2e";
const COMPLETO = "1c9c6a4e-5f1d-4c3b-9a8e-7d6c5b4a3f2e";
const SERVIDOR = {
  ok: true, preco_base: 89.9, dias_teste: 7, computadores: 2,
  base: ["VENDAS", "ESTOQUE", "FINANCEIRO"],
  adicionais: [{ codigo: "CLIENTES", preco: 29.9 }, { codigo: "ORDENS", preco: 29.9 }, { codigo: "AGENDA", preco: 39.9 }],
  planos: [
    { id: SALAO, nome: "Salão", descricao: "Hora marcada", modulos: ["AGENDA", "CLIENTES", "FINANCEIRO"],
      preco: 99.9, preco_cheio: 119.9, promo_rotulo: "Novembro", promo_ate: "2026-11-30", destaque: true, assinavel: true },
    { id: COMPLETO, nome: "Completo", modulos: ["VENDAS"], preco: 199.9, preco_cheio: null, assinavel: false },
    { id: "nao-e-uuid", nome: "Torto", modulos: [], preco: 1 },
  ],
  combinacoes: ["", "AGENDA+ORDENS"],
};
const config = configDoServidor(SERVIDOR);
const semPlanos = configDoServidor({ ...SERVIDOR, planos: [] });

// os tres planos que estao no ar desde 27/11/2026
const START = "eb88ee9d-5844-4e3f-b766-bb242642fad8";
const PRO = "a96cb1a6-7557-45ba-a054-396f369e6091";
const ENTERPRISE = "97a00b92-3124-4a24-a3b7-4c38d1ff7109";
const escada = configDoServidor({
  ok: true, preco_base: 39.8, dias_teste: 8, automatica: true,
  planos: [
    { id: START, nome: "DUMTech Start", preco: 59.9, assinavel: true,
      modulos: ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES"] },
    { id: PRO, nome: "DUMTech Professional", preco: 119.9, destaque: true, assinavel: true,
      modulos: ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "AGENDA"] },
    { id: ENTERPRISE, nome: "DUMTech Enterprise", preco: 199.9, assinavel: true,
      modulos: ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "ORDENS", "AGENDA"] },
  ],
});

test("a vitrine do servidor e conferida, e lixo fica de fora", () => {
  assert.equal(config.precoBase, 89.9);
  assert.equal(config.computadores, 2);
  assert.equal(config.planos.length, 2, "plano com id torto entrou");
  assert.equal(config.planos[0].precoCheio, 119.9);
  assert.equal(configDoServidor({ ok: true, preco_base: "abc" }), null);
  assert.equal(configDoServidor(null), null);
});

test("sem escolha feita, vale o recomendado; sem recomendado, o primeiro", () => {
  assert.equal(planoPadrao(config), SALAO);
  assert.equal(planoPadrao({ ...config, planos: config.planos.map((p) => ({ ...p, destaque: false })) }), SALAO);
  assert.equal(planoPadrao(escada), PRO);
  assert.equal(planoPadrao(semPlanos), null);
  assert.equal(resumo(criarPlano(escada)).nome, "DUMTech Professional");
  assert.equal(resumo(criarPlano(escada, START)).nome, "DUMTech Start");
  assert.equal(resumo(criarPlano(escada, "outro")).nome, "DUMTech Professional", "id que nao existe cai no padrao");
});

test("sem plano nenhum, a pagina vende a base sozinha (nunca fica sem preco)", () => {
  const r = resumo(criarPlano(semPlanos));
  assert.equal(r.tipo, "montado");
  assert.equal(r.total, 89.9);
  assert.equal(r.nome, "Plano base");
  assert.deepEqual(r.linhas.map((l) => l.texto), ["Plano base"]);
  assert.deepEqual(r.pedido, { plano: null, cupom: "", adicionais: [] });
  assert.ok(r.assinavel, "a base tem link");
  assert.ok(!resumo(criarPlano({ ...semPlanos, combinacoes: new Set() })).assinavel, "sem link e sem cartao");
  assert.ok(resumo(criarPlano({ ...semPlanos, combinacoes: new Set(), automatica: true })).assinavel, "com cartao");
  // sem resposta do servidor ainda: quem decide e o cadastro
  assert.ok(resumo(criarPlano(CONFIG_PADRAO)).assinavel);
  assert.equal(chaveCombinacao(["ordens", "AGENDA", "ORDENS"]), "AGENDA+ORDENS");
});

test("o padrao local nao promete cartao nem plano", () => {
  assert.equal(config.automatica, false, "sem o campo, desligada");
  assert.equal(CONFIG_PADRAO.automatica, false);
  assert.deepEqual(CONFIG_PADRAO.planos, []);
  assert.equal(CONFIG_PADRAO.precoBase, 49.9);
});

test("plano pronto: preco de/por, modulos pelo nome e o pedido leva so o id", () => {
  const r = resumo(escolherPronto(criarPlano(config), SALAO));
  assert.equal(r.tipo, "pronto");
  assert.equal(r.total, 99.9);
  assert.equal(r.totalCheio, 119.9);
  assert.equal(r.rotulo, "Novembro");
  assert.equal(r.linhas[0].detalhe, "Agenda · Clientes · Financeiro");
  assert.deepEqual(r.pedido, { plano: SALAO, cupom: "", adicionais: [] });
  assert.ok(!resumo(escolherPronto(criarPlano(config), COMPLETO)).assinavel);
  // id que nao existe nao troca a escolha
  assert.equal(resumo(escolherPronto(criarPlano(config, COMPLETO), "outro")).pedido.plano, COMPLETO);
});

test("cupom: libera o plano dele e sai com tirarCupom", () => {
  const resposta = { ok: true, codigo: "PARCEIRO10", descricao: "Parceiro Joao",
                     plano: { id: COMPLETO, nome: "Parceiro", modulos: ["VENDAS", "ESTOQUE"], preco: 69.9, assinavel: true } };
  const comCupom = aplicarCupom(criarPlano(config), resposta);
  const r = resumo(comCupom);
  assert.equal(r.tipo, "cupom");
  assert.equal(r.total, 69.9);
  assert.deepEqual(r.pedido, { plano: null, cupom: "PARCEIRO10", adicionais: [] });
  assert.equal(resumo(tirarCupom(comCupom)).pedido.plano, SALAO, "sem o cupom, volta o plano escolhido");
  assert.equal(resumo(aplicarCupom(criarPlano(config), { ok: false })).tipo, "pronto");
  assert.equal(resumo(escolherPronto(comCupom, SALAO)).tipo, "pronto", "escolher um plano tira o cupom");
  assert.equal(codigoDeCupom(" parceiro10 "), "PARCEIRO10");
  assert.equal(codigoDeCupom("<x>"), "");
});

test("a resposta do servidor chegando depois mantem a escolha que ainda vale (e o cupom)", () => {
  const local = criarPlano(CONFIG_PADRAO);
  assert.equal(resumo(local).tipo, "montado", "antes do servidor, so a base");
  assert.equal(resumo(comConfig(local, config)).pedido.plano, SALAO, "chegou: o recomendado");
  const escolhido = escolherPronto(criarPlano(config), COMPLETO);
  assert.equal(resumo(comConfig(escolhido, config)).pedido.plano, COMPLETO);
  assert.equal(resumo(comConfig(escolhido, semPlanos)).tipo, "montado", "o plano saiu da vitrine");
  const comCupom = aplicarCupom(criarPlano(config), { ok: true, codigo: "X10", plano: { id: COMPLETO, nome: "P", modulos: ["VENDAS"], preco: 9 } });
  assert.equal(resumo(comConfig(comCupom, config)).tipo, "cupom");
});

test("os cartoes: a mesma ordem de linhas em todos, os que mais planos tem primeiro", () => {
  assert.deepEqual(modulosDaVitrine(escada.planos),
    ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "AGENDA", "ORDENS"]);
  assert.deepEqual(modulosDaVitrine(config.planos), ["VENDAS", "FINANCEIRO", "CLIENTES", "AGENDA"],
    "empate: a ordem do balcao (Vendas antes de Clientes)");
  assert.deepEqual(modulosDaVitrine([]), []);
  assert.deepEqual(modulosDaVitrine([{ modulos: ["VENDAS", "VENDAS"] }]), ["VENDAS"], "repetido nao vira duas linhas");
});

test("o Fazer upgrade do Hub: o plano mais barato que tem o modulo pedido", () => {
  assert.equal(planoQueCobre(escada, ["AGENDA"]), PRO);
  assert.equal(planoQueCobre(escada, ["ordens"]), ENTERPRISE);
  assert.equal(planoQueCobre(escada, ["CLIENTES"]), START);
  assert.equal(planoQueCobre(escada, ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORDENS"]), ENTERPRISE);
  assert.equal(planoQueCobre(escada, ["CELULAR"]), null, "nenhum plano tem");
  assert.equal(planoQueCobre(escada, []), null);
});

test("o plano de quem ja assina: o que tem exatamente os modulos dele", () => {
  assert.equal(planoAtual(escada, ["CLIENTES", "VENDAS", "ESTOQUE", "FINANCEIRO"]), START);
  assert.equal(planoAtual(escada, ["VENDAS", "ESTOQUE"]), null, "montado antigo nao bate com plano nenhum");
  assert.equal(planoAtual(escada, []), null);
});

test("quem chegou pelo Hub: vitalicio nunca vira mensal", () => {
  assert.equal(perfil({ tipo: "vitalicia", produtos: ["VENDAS"] }), "vitalicio");
  assert.equal(perfil({ tipo: "assinatura" }), "mensal");
  assert.equal(perfil({ tipo: "teste" }), "mensal");
  assert.equal(perfil({ tipo: "" }), "novo");
  assert.equal(perfil(null), "novo");
});

test("o selo da promocao e o 'a partir de'", () => {
  assert.equal(descontoDe(99.9, 119.9), 17);
  assert.equal(descontoDe(80, 100), 20);
  assert.equal(descontoDe(100, null), 0);
  assert.equal(descontoDe(100, 90), 0, "de/por ao contrario nao vira desconto");
  assert.equal(precoInicial(escada), 59.9);
  assert.equal(precoInicial(semPlanos), 89.9, "sem plano, a base");
});

test("o formulario e conferido com texto de gente", () => {
  assert.match(problemaNoCadastro({ nome: " ", email: "a@b.com" }), /nome/);
  assert.match(problemaNoCadastro({ nome: "Ana", email: "a@b" }), /e-mail/);
  assert.match(problemaNoCadastro({ nome: "Ana", email: "a@b.com", whatsapp: "1234" }), /WhatsApp/);
  assert.equal(problemaNoCadastro({ nome: "Ana", email: "a@b.com", whatsapp: "(11) 90000-0001" }), "");
});

test("o preco grande separa reais e centavos", () => {
  assert.deepEqual(partesDoPreco(89.9), { inteiro: "89", centavos: "90" });
  assert.deepEqual(partesDoPreco(1209.5), { inteiro: "1.209", centavos: "50" });
});
