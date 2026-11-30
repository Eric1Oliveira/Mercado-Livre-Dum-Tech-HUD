// A regra das telas da mensalidade no painel (sem DOM, sem rede).
//
//     cd painel && npm test

import test from "node:test";
import assert from "node:assert/strict";

import {
  camposDaSituacao, chaveCombinacao, conferirVitrine, dataDaqui, descontoDaPromo, descreverEvento, linkDoCupom,
  linhasDaVitrine, moverNaVitrine, mudancasDaFicha, numerosDosPlanos, ordenarPlanos, posicaoNaVitrine, precoComDesconto,
  precoVigente, problemaDoAviso,
  problemaDoCupom, problemaDoPlano, promoVigente, situacaoDoAviso, situacaoDoPlano, todasAsCombinacoes,
  totalDaCombinacao,
} from "../js/mensalidade.js";

const sem = (texto) => String(texto).replace(/ /g, " ");

test("a chave da combinacao e a mesma do banco", () => {
  assert.equal(chaveCombinacao(["ORDENS", "agenda", "ORDENS"]), "AGENDA+ORDENS");
  assert.equal(chaveCombinacao([]), "");
});

test("todas as combinacoes do monte o seu, da menor para a maior", () => {
  const todas = todasAsCombinacoes(["CLIENTES", "AGENDA", "ORDENS"]);
  assert.equal(todas.length, 8);
  assert.deepEqual(todas[0], []);
  assert.deepEqual(todas.at(-1), ["CLIENTES", "AGENDA", "ORDENS"]);
  assert.ok(todas.findIndex((c) => c.length === 2) > todas.findIndex((c) => c.length === 1));
});

test("o total de uma combinacao: base + o preco de cada adicional", () => {
  const adicionais = [{ codigo: "AGENDA", preco: 39.9 }, { codigo: "ORDENS", preco: 29.9 }];
  assert.equal(totalDaCombinacao(89.9, adicionais, ["AGENDA", "ORDENS"]), 159.7);
  assert.equal(totalDaCombinacao(89.9, adicionais, []), 89.9);
});

test("o historico em portugues de gente", () => {
  const ajuste = descreverEvento({ tipo: "ajustou", detalhe: {
    modulos: { de: ["VENDAS"], para: ["AGENDA", "VENDAS"] }, valor: { de: 89.9, para: 99.9 },
    computadores: { de: 1, para: 2 }, anotacoes: true } });
  assert.match(ajuste.titulo, /Assinatura ajustada/);
  assert.match(sem(ajuste.detalhe), /entrou Agenda/);
  assert.match(sem(ajuste.detalhe), /valor de R\$ 89,90 para R\$ 99,90/);
  assert.match(ajuste.detalhe, /computadores de 1 para 2/);
  assert.match(ajuste.detalhe, /anotações/);
  assert.match(sem(descreverEvento({ tipo: "pediu", detalhe: { plano: "Salão", valor: 99.9, cupom: "PARCEIRO10" } }).titulo),
               /Pediu para assinar o plano Salão por R\$ 99,90 com o cupom PARCEIRO10/);
  assert.match(descreverEvento({ tipo: "falhou", detalhe: { ate: "2026-11-10" } }).titulo, /10\/11\/2026/);
  assert.equal(descreverEvento({ tipo: "qualquer" }).titulo, "qualquer");

  // cancelou sozinho pelo site: o painel mostra quem foi e o motivo
  const peloSite = descreverEvento({ tipo: "cancelou", detalhe: { ate: "2026-12-04", pelo: "cliente", motivo: "Ficou caro para mim" } });
  assert.match(peloSite.titulo, /pelo cliente, no site/);
  assert.match(peloSite.titulo, /04\/12\/2026/);
  assert.equal(peloSite.detalhe, "Motivo: Ficou caro para mim");
  assert.equal(descreverEvento({ tipo: "cancelou", detalhe: { pelo: "cliente" } }).detalhe, "", "sem motivo, sem linha");
  assert.doesNotMatch(descreverEvento({ tipo: "cancelou", detalhe: { ate: "2026-12-04" } }).titulo, /cliente/,
                      "cancelado pelo painel continua como antes");
});

test("a ficha manda so o que mudou", () => {
  const antes = { plano_id: null, modulos: ["VENDAS", "ESTOQUE"], valor_mensal: 89.9, max_computadores: 1,
                  expira_em: null, observacoes: "" };
  assert.deepEqual(mudancasDaFicha(antes, { plano: "", modulos: ["ESTOQUE", "VENDAS"], valor: 89.9,
                                            computadores: 1, ate: "", observacoes: "" }), {});
  assert.deepEqual(mudancasDaFicha(antes, { plano: "", modulos: ["VENDAS"], valor: 99.9, computadores: 2,
                                            ate: "", observacoes: "Ligar dia 5" }),
                   { modulos: ["VENDAS"], valor: 99.9, computadores: 2, observacoes: "Ligar dia 5" });
  const PLANO = "0b9c6a4e-5f1d-4c3b-9a8e-7d6c5b4a3f2e";
  assert.deepEqual(mudancasDaFicha(antes, { plano: PLANO, modulos: ["VENDAS"], valor: 89.9, computadores: 1,
                                            ate: "", observacoes: "" }), { plano: PLANO });
  assert.deepEqual(mudancasDaFicha({ ...antes, expira_em: "2026-11-10" },
                                   { plano: "", modulos: ["VENDAS", "ESTOQUE"], valor: 89.9, computadores: 1,
                                     ate: "2026-11-20", observacoes: "" }), { ate: "2026-11-20" });
});

test("o plano pronto e conferido antes de salvar", () => {
  const bom = { nome: "Salão", modulos: ["AGENDA"], preco: 79.9, link: "", promo_preco: null, promo_ate: "", promo_link: "" };
  assert.equal(problemaDoPlano(bom), "");
  assert.match(problemaDoPlano({ ...bom, nome: " " }), /nome/);
  assert.match(problemaDoPlano({ ...bom, modulos: [] }), /módulo/);
  assert.match(problemaDoPlano({ ...bom, preco: -1 }), /preço/);
  assert.equal(problemaDoPlano({ ...bom, link: "" }), "", "o cartao dispensa link");
  assert.match(problemaDoPlano({ ...bom, promo_preco: 59.9 }), /até quando/);
  assert.match(problemaDoPlano({ ...bom, promo_preco: 99.9, promo_ate: "2026-12-01" }), /menor/);
});

test("faixa de aviso: situacao pelas datas", () => {
  const hoje = "2026-11-04";
  assert.equal(situacaoDoAviso({ ativo: true, inicio: "2026-11-01", fim: "2026-11-30" }, hoje), "no_ar");
  assert.equal(situacaoDoAviso({ ativo: true, inicio: "2026-11-10", fim: null }, hoje), "programado");
  assert.equal(situacaoDoAviso({ ativo: true, inicio: "2026-10-01", fim: "2026-10-31" }, hoje), "encerrado");
  assert.equal(situacaoDoAviso({ ativo: false, inicio: "2026-11-01" }, hoje), "desligado");
  assert.match(problemaDoAviso({ texto: "", link: "" }), /texto/);
  assert.match(problemaDoAviso({ texto: "Oi", link: "javascript:x" }), /link/);
  assert.equal(problemaDoAviso({ texto: "Oi", link: "#plano", inicio: "2026-11-01", fim: "" }), "");
  assert.match(problemaDoAviso({ texto: "Oi", link: "", inicio: "2026-11-10", fim: "2026-11-01" }), /fim/);
});

test("cupom: codigo, plano e o link pronto do parceiro", () => {
  assert.equal(problemaDoCupom({ codigo: "PARCEIRO10", plano_id: "x" }), "");
  assert.match(problemaDoCupom({ codigo: "a", plano_id: "x" }), /código/);
  assert.match(problemaDoCupom({ codigo: "PARCEIRO10", plano_id: "" }), /plano/);
  assert.equal(linkDoCupom("https://dumtechsolution.com/", "parceiro10"), "https://dumtechsolution.com/?cupom=PARCEIRO10#plano");
});

// ------------------------------------------------------- a vitrine (Planos) --
const START = { id: "s", nome: "Start", modulos: ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES"], preco: 59.9,
                ativo: true, visivel: true, destaque: false, ordem: 1, criado_em: "2026-11-20", descricao: "Para começar" };
const PRO = { id: "p", nome: "Professional", modulos: [...START.modulos, "ORCAMENTOS", "AGENDA"], preco: 119.9,
              ativo: true, visivel: true, destaque: true, ordem: 2, criado_em: "2026-11-20", descricao: "Para crescer" };
const ENT = { id: "e", nome: "Enterprise", modulos: [...PRO.modulos, "ORDENS"], preco: 199.9,
              ativo: true, visivel: true, destaque: false, ordem: 3, criado_em: "2026-11-20", descricao: "Completo" };
const MODULOS = ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "ORDENS", "AGENDA"]
  .map((codigo) => ({ codigo, papel: "adicional" }));

test("vitrine: os dois interruptores viram um estado so, e voltam", () => {
  assert.equal(situacaoDoPlano(START), "site");
  assert.equal(situacaoDoPlano({ ...START, visivel: false }), "cupom");
  assert.equal(situacaoDoPlano({ ...START, ativo: false }), "desligado");
  assert.deepEqual(camposDaSituacao("site"), { ativo: true, visivel: true });
  assert.deepEqual(camposDaSituacao("cupom"), { ativo: true, visivel: false });
  assert.deepEqual(camposDaSituacao("desligado"), { ativo: false }, "desligar guarda o visivel");
});

test("vitrine: mover renumera 1, 2, 3 e manda so o que mudou", () => {
  const empate = { ...ENT, ordem: 1, criado_em: "2026-11-21" };
  assert.deepEqual(ordenarPlanos([PRO, empate, START]).map((p) => p.id), ["s", "e", "p"], "empate: quem veio antes");
  assert.deepEqual(moverNaVitrine([START, PRO, ENT], "e", -1), [{ id: "p", ordem: 3 }, { id: "e", ordem: 2 }]
    .sort((a, b) => a.ordem - b.ordem));
  assert.deepEqual(moverNaVitrine([START, PRO, ENT], "s", -1), [], "o primeiro nao sobe");
  assert.deepEqual(moverNaVitrine([START, PRO, ENT], "e", 1), [], "o ultimo nao desce");
  const cupom = { ...ENT, id: "c", visivel: false, ordem: 0 };
  assert.deepEqual(moverNaVitrine([START, PRO, cupom], "p", -1), [{ id: "p", ordem: 1 }, { id: "s", ordem: 2 }],
    "plano so de cupom nao entra na conta");
});

test("promocao: vigente, o preco de hoje e o desconto que termina em ,90", () => {
  const promo = { ...PRO, promo_preco: 95.9, promo_ate: "2026-11-30" };
  assert.ok(promoVigente(promo, "2026-11-27"));
  assert.ok(!promoVigente(promo, "2026-12-01"));
  assert.equal(precoVigente(promo, "2026-11-27"), 95.9);
  assert.equal(precoVigente(promo, "2026-12-01"), 119.9);
  assert.equal(descontoDaPromo(119.9, 95.9), 20);
  assert.equal(descontoDaPromo(119.9, null), 0);
  assert.equal(precoComDesconto(119.9, 20), 95.9);
  assert.equal(precoComDesconto(59.9, 10), 53.9);
  assert.equal(precoComDesconto(199.9, 15), 169.9);
  assert.equal(precoComDesconto(10, 5), 9.5, "preco pequeno: o ,90 daria desconto demais");
  assert.ok(precoComDesconto(59.9, 10) <= 59.9 * 0.9, "nunca menos desconto que o prometido");
});

test("promocao: os atalhos de data", () => {
  assert.equal(dataDaqui("2026-11-27", { fimDoMes: true }), "2026-11-30");
  assert.equal(dataDaqui("2026-12-15", { fimDoMes: true }), "2026-12-31");
  assert.equal(dataDaqui("2026-02-10", { fimDoMes: true }), "2026-02-28");
  assert.equal(dataDaqui("2026-11-27", { dias: 7 }), "2026-12-04");
  assert.equal(dataDaqui("2026-12-30", { dias: 3 }), "2027-01-02");
});

test("os numeros de cada plano: quem paga e quanto entra (so consulta nao conta)", () => {
  const numeros = numerosDosPlanos([
    { plano_id: "p", tipo: "assinatura", situacao: "em_dia", valor: 119.9 },
    { plano_id: "p", tipo: "assinatura", situacao: "pendente", valor: 99.9 },
    { plano_id: "p", tipo: "assinatura", situacao: "consulta", valor: 119.9 },
    { plano_id: "p", tipo: "teste", situacao: "teste", valor: 119.9 },
    { plano_id: null, tipo: "assinatura", situacao: "em_dia", valor: 39.8 },
  ]);
  assert.deepEqual(numeros.get("p"), { assinantes: 2, receita: 219.8 });
  assert.equal(numeros.get("s"), undefined);
});

test("conferir a vitrine: tudo certo nao avisa nada", () => {
  assert.deepEqual(conferirVitrine([START, PRO, ENT], MODULOS, "2026-11-27"), []);
});

test("conferir a vitrine: o que o cliente veria de estranho", () => {
  const textos = (planos, modulos = MODULOS) => conferirVitrine(planos, modulos, "2026-11-27").map((a) => sem(a.texto));
  assert.match(conferirVitrine([], MODULOS)[0].texto, /Nenhum plano no site/);
  assert.equal(conferirVitrine([], MODULOS)[0].tom, "ruim");
  assert.ok(textos([START, { ...PRO, destaque: false }, ENT]).some((t) => /Nenhum plano recomendado/.test(t)));
  assert.ok(textos([START, PRO, { ...ENT, destaque: true }]).some((t) => /2 planos com o selo/.test(t)));
  assert.ok(textos([START, PRO, { ...ENT, preco: 99.9 }]).some((t) => t === "Enterprise tem tudo do Professional e mais, mas custa menos."));
  assert.ok(textos([START, PRO, { ...ENT, modulos: PRO.modulos }]).some((t) => /Professional e Enterprise têm os mesmos módulos/.test(t)));
  assert.ok(textos([START, PRO]).some((t) => /Ordem de Serviço não está em nenhum plano/.test(t)));
  assert.ok(textos([START, PRO, { ...ENT, promo_preco: 149.9, promo_ate: "2026-11-20" }])
    .some((t) => /promoção do Enterprise acabou em 20\/11\/2026/.test(t)));
  assert.ok(textos([START, PRO, { ...ENT, promo_preco: 149.9, promo_ate: "2026-11-29" }])
    .some((t) => /promoção do Enterprise acaba em/.test(t)));
  assert.ok(textos([START, PRO, { ...ENT, descricao: " " }]).some((t) => /Enterprise sem a frase/.test(t)));
  // plano desligado ou so de cupom nao entra na escada nem nos modulos vendidos
  assert.deepEqual(textos([START, PRO, ENT, { ...ENT, id: "x", nome: "Velho", ativo: false, preco: 1 }]), []);
});

test("vitrine: por um plano numa posicao abre a vaga e manda so o que mudou", () => {
  assert.deepEqual(posicaoNaVitrine([START, PRO, ENT], "e", 1), [{ id: "s", ordem: 2 }, { id: "p", ordem: 3 }]);
  assert.deepEqual(posicaoNaVitrine([START, PRO, ENT], "novo", 2), [{ id: "p", ordem: 3 }, { id: "e", ordem: 4 }]);
  assert.deepEqual(posicaoNaVitrine([START, PRO, ENT], "p", 2), [], "ja estava ali");
  assert.deepEqual(posicaoNaVitrine([START, PRO, ENT], "novo", 99), [], "depois do ultimo");
});

test("a previa do editor desenha as linhas na ordem do site (a escada)", () => {
  assert.deepEqual(linhasDaVitrine([START, PRO, ENT]),
    ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "AGENDA", "ORDENS"]);
  assert.deepEqual(linhasDaVitrine([]), []);
});
